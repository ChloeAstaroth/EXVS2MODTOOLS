"""Upgrade the three-channel MESH 1.8 output of our FBX converter."""
import struct

MINIMAL = [(0,820,0,0,0),(1,820,0,12,0),(4,1079,1,0,0)]
FRAME = MINIMAL[:2] + [(2,820,0,24,0),(3,820,0,36,0),
                       (2,820,0,48,1),(3,820,0,60,1),MINIMAL[2]]
LAYOUTS = [
    FRAME + [(5,1079,1,8,1)],
    FRAME + [(5,1079,1,8,1),(8,1076,1,16,0)],
    FRAME + [(5,1079,1,8,0),(5,1079,1,16,1),(8,1076,1,24,0)]
]


def ptr(data, pos):
    return pos + struct.unpack_from('<Q',data,pos)[0]


def layout(data, obj):
    count = struct.unpack_from('<Q',data,obj+200)[0]
    if count > 32:
        return []
    return list(struct.iter_unpack('<5I',memoryview(data)[ptr(data,obj+192):][:20*count]))


def minimal(data):
    return (data[16:24] == b'HSEM\x01\0\x08\0' and
            layout(data,ptr(data,136)) == MINIMAL)


def vertex_buffers(obj, attrs):
    import numpy as np
    p,n,uv = [a[0].data for a in (obj.positions,obj.normals,obj.texture_coordinates)]
    if not len(p) or not all(np.isfinite(x).all() for x in (p,n,uv)):
        raise ValueError('无效网格顶点')
    tri = obj.vertex_indices.reshape(-1,3)
    i,j,k = tri.T
    e,f = p[j]-p[i],p[k]-p[i]
    u,v = uv[j]-uv[i],uv[k]-uv[i]
    det = u[:,0]*v[:,1]-u[:,1]*v[:,0]
    inv = np.divide(1,det,out=np.zeros_like(det),where=abs(det)>1e-10)[:,None]
    def accumulate(values):
        out = np.zeros_like(p)
        for corner in tri.T:
            np.add.at(out,corner,values)
        return out
    def unit(x, fallback):
        length = np.linalg.norm(x,axis=1,keepdims=True)
        return np.where(length>1e-8,x/np.maximum(length,1e-8),fallback)
    n = unit(n,np.array([0,1,0],np.float32))
    t = accumulate((e*v[:,1:]-f*u[:,1:])*inv)
    b = accumulate((f*u[:,:1]-e*v[:,:1])*inv)
    axis = np.eye(3,dtype=np.float32)[np.argmin(abs(n),axis=1)]
    t = unit(t-n*(n*t).sum(1,keepdims=True),unit(np.cross(axis,n),0))
    cross = np.cross(n,t)
    b = np.where((cross*b).sum(1,keepdims=True)<0,-cross,cross)
    channels = {4:uv,5:uv,8:np.ones((len(p),4),np.float32)}
    streams = [np.column_stack((p,n,b,t,b,t)),
               np.column_stack([channels[a[0]] for a in attrs if a[2]==1])]
    if not all(np.isfinite(x).all() for x in streams):
        raise ValueError('切线计算失败')
    return [x.astype('<f4',copy=False).tobytes() for x in streams]


def upgrade(path, template=None):
    import ssbh_data_py as ss
    data = path.read_bytes()
    if not minimal(data):
        return False
    attrs = LAYOUTS[1]
    rig_flag = 0
    if template:
        ref = template.read_bytes()
        if ref[16:24] == data[16:24]:
            candidate = layout(ref,ptr(ref,136))
            if candidate in LAYOUTS:
                attrs = candidate
                if struct.unpack_from('<Q',ref,216)[0]:
                    rig_flag = ref[ptr(ref,208)+17]
    mesh = ss.mesh_data.read_mesh(str(path))
    # Keep strings, object records, index and rigging data. Replace the
    # attribute tables and both populated vertex streams before the indices.
    out = bytearray(data[:ptr(data,152)])
    def link(pos):
        out.extend(bytes(-len(out)%8))
        struct.pack_into('<Q',out,pos,len(out)-pos)
    streams = [bytearray(),bytearray(),bytearray(),bytearray()]
    for j,obj in enumerate(mesh.objects):
        pos = ptr(data,136)+208*j
        if layout(data,pos)!=MINIMAL:
            raise ValueError('不支持混合顶点布局')
        link(pos+192)
        struct.pack_into('<Q',out,pos+200,len(attrs))
        for attr in attrs:
            out.extend(struct.pack('<5I',*attr))
        parts = vertex_buffers(obj,attrs)
        count = len(obj.positions[0].data)
        struct.pack_into('<4I',out,pos+36,*(len(x) for x in streams))
        struct.pack_into('<4I',out,pos+52,72,len(parts[1])//count,32,0)
        for stream,part in zip(streams,parts):
            stream.extend(part)
        streams[2].extend(bytes(count*32))
    link(152)
    out.extend(struct.pack('<4I',*(len(s) for s in streams)))
    link(176)
    table = len(out)
    out.extend(bytes(64))
    for j,stream in enumerate(streams):
        link(table+16*j)
        struct.pack_into('<Q',out,table+16*j+8,len(stream))
        out.extend(stream)
    link(192)
    out.extend(data[ptr(data,192):ptr(data,208)])
    link(208)
    rig = len(out)
    out.extend(data[ptr(data,208):])
    for j in range(struct.unpack_from('<Q',data,216)[0]):
        out[rig+40*j+17] = rig_flag
    path.write_bytes(out)
    return True
