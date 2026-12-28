"""Binary FBX 7.4 export of the same XVPV motion data used by viewer.js."""
import array
import io
import json
import math
import struct
import zlib

TICK = 46186158000 // 60
IDENTITY = (1.,0.,0.,0., 0.,1.,0.,0., 0.,0.,1.,0., 0.,0.,0.,1.)


class Long(int):
    pass


def prop(v):
    if isinstance(v, Long):
        return struct.pack('<cq', b'L', v)
    if isinstance(v, int):
        return struct.pack('<ci', b'I', v)
    if isinstance(v, float):
        return struct.pack('<cd', b'D', v)
    if isinstance(v, str):
        raw = v.encode()
        return struct.pack('<cI', b'S', len(raw)) + raw
    raw = v.tobytes()
    data = zlib.compress(raw, 1)
    return struct.pack('<cIII', b'l' if v.typecode == 'q' else v.typecode.encode(),
                       len(v), 1, len(data)) + data


def node(name, *args, children=()):
    return name.encode(), args, children


def write_node(f, item):
    name, args, children = item
    start = f.tell()
    data = b''.join(map(prop, args))
    f.write(bytes(13) + name + data)
    if children:
        for child in children:
            write_node(f, child)
        f.write(bytes(13))
    end = f.tell()
    f.seek(start)
    f.write(struct.pack('<IIIB', end, len(args), len(data), len(name)))
    f.seek(end)


def properties(*items):
    return node('Properties70', children=[
        node('P', key, kind, {'double':'Number', 'int':'Integer', 'KTime':'Time'}.get(kind,''),
             'A' if kind.startswith('Lcl ') else '', *values)
        for key, kind, *values in items])


def arr(name, values, code='d'):
    return node(name, array.array(code, values))


def mul(a, b):
    return [sum(a[i+4*k]*b[j+k] for k in range(4))
            for j in range(0,16,4) for i in range(4)]


def euler(m, prev=None):
    # XYZ local rotation, column-major. Choose the nearest equivalent Euler triple.
    y = math.atan2(-m[2], math.hypot(m[0], m[1]))
    x, z = math.atan2(m[6], m[10]), math.atan2(m[1], m[0])
    if math.hypot(m[0], m[1]) < 1e-7:
        x, z = math.atan2(-m[9], m[5]), 0
    angles = tuple(map(math.degrees, (x,y,z)))
    if prev is None:
        return angles
    x,y,z = angles
    choices = [tuple(p + math.remainder(a-p,360) for a,p in zip(option,prev))
               for option in (angles, (180+x,180-y,180+z))]
    return min(choices, key=lambda v: math.dist(v,prev))


def rotation(q, prev):
    x,y,z,w = q
    k = 2 / (sum(a*a for a in q) or 1)
    return euler((1-k*(y*y+z*z), k*(x*y+w*z), k*(x*z-w*y), 0,
                  k*(x*y-w*z), 1-k*(x*x+z*z), k*(y*z+w*x), 0,
                  k*(x*z+w*y), k*(y*z-w*x), 1-k*(x*x+y*y)), prev)


def decompose(m):
    s = [math.hypot(*m[i:i+3]) for i in (0,4,8)]
    if min(s) < 1e-10:
        raise ValueError('骨骼绑定矩阵含零缩放')
    if (m[0]*(m[5]*m[10]-m[6]*m[9]) - m[4]*(m[1]*m[10]-m[2]*m[9])
            + m[8]*(m[1]*m[6]-m[2]*m[5])) < 0:
        s[0] *= -1
    return m[12:15], euler([m[i]/s[i//4] for i in range(12)]), s


def export(pack, filename):
    size = struct.unpack_from('<I',pack,4)[0]
    meta = json.loads(pack[8:8+size])
    buf = memoryview(pack)[12+size:]
    def read(offset, n, code='f'):
        return struct.unpack_from('<%d%s' % (n,code), buf, offset)

    motion = meta.get('motion', {'frames':1,'nodes':[],'unmatchedCount':0})
    bones = meta['bones']
    frames = motion['frames']
    if 'motion' in meta and (not motion['nodes'] or not meta['stats']['skinnedVerts']):
        raise ValueError('主体模型缺少蒙皮或没有匹配的动作骨骼，无法导出动画 FBX')
    if not 1 <= frames <= 100000:
        raise ValueError('动作帧数异常')
    stop = Long((frames-1)*TICK)
    objects, links = [], []
    def add(kind, name, subtype, *children):
        uid = Long(10000+len(objects))
        tag = kind.replace('Animation', 'Anim')
        if subtype == 'Cluster':
            tag = 'SubDeformer'
        objects.append(node(kind, uid, name+'\x00\x01'+tag, subtype, children=children))
        return uid

    def connect(src, dst, field=None):
        links.append(node('C','OO',src,Long(dst)) if field is None else
                     node('C','OP',src,Long(dst),field))

    if 'motion' in meta:
        stack = add('AnimationStack', motion['name'], '', properties(
            ('LocalStart','KTime',Long(0)), ('LocalStop','KTime',stop),
            ('ReferenceStart','KTime',Long(0)), ('ReferenceStop','KTime',stop)))
        layer = add('AnimationLayer','BaseLayer','', node('Version',100))
        connect(layer,stack)
    names = ('Lcl Translation','Lcl Rotation','Lcl Scaling')
    rest = [read(meta['rest']+64*i,16) for i in range(len(bones))]
    bind = [decompose(m) for m in rest]
    ids, world = [], {}
    for bone, trs in zip(bones,bind):
        uid = add('Model',bone['name'],'LimbNode',node('Version',232),
                  properties(*[(key,key,*v) for key,v in zip(names,trs)],
                             ('InheritType','enum',1)))
        ids.append(uid)
        connect(add('NodeAttribute',bone['name'],'LimbNode',node('TypeFlags','Skeleton')),uid)

    def global_matrix(i):
        if i not in world:
            parent = bones[i]['parent']
            world[i] = rest[i] if parent is None or parent < 0 else mul(global_matrix(parent),rest[i])
        return world[i]

    for i,bone in enumerate(bones):
        parent = bone['parent']
        connect(ids[i],0 if parent is None or parent < 0 else ids[parent])
        global_matrix(i)

    for track in motion['nodes']:
        i = track['bone']
        prev = bind[i][1]
        samples = []
        for frame in range(frames):
            v = read(track['off']+40*min(frame,track['count']-1),10)
            prev = rotation(v[3:7],prev)
            samples.append((v[:3],prev,v[7:]))
        for axis, letter in enumerate('TRS'):
            if track['keep'+letter]:
                continue
            channel = add('AnimationCurveNode',letter,'',properties(*[
                ('d|'+xyz,'Number',bind[i][axis][k]) for k,xyz in enumerate('XYZ')]))
            connect(channel,layer)
            connect(channel,ids[i],names[axis])
            for k,xyz in enumerate('XYZ'):
                curve = add('AnimationCurve','','',node('Default',samples[0][axis][k]),
                            node('KeyVer',4008),arr('KeyTime',range(0,stop+1,TICK),'q'),
                            arr('KeyValueFloat',(v[axis][k] for v in samples),'f'),
                            arr('KeyAttrFlags',[4],'i'),arr('KeyAttrDataFloat',[0]*4,'f'),
                            arr('KeyAttrRefCount',[frames],'i'))
                connect(curve,channel,'d|'+xyz)

    pose = dict(zip(ids,(world[i] for i in range(len(ids)))))
    for obj in meta['objects']:
        n, count = obj['vcount'],obj['icount']
        if not count:
            continue
        label = obj['name']
        mesh = add('Model',label,'Mesh',node('Version',232),node('Shading','Y'))
        connect(mesh,0)
        indices = list(read(obj['idx'],count,'I'))
        indices[2::3] = [~x for x in indices[2::3]]
        direct = [node('MappingInformationType','ByVertice'),node('ReferenceInformationType','Direct')]
        uv = read(obj['uv'],2*n)
        geom = add('Geometry',label,'Mesh',node('GeometryVersion',124),
                   arr('Vertices',read(obj['pos'],3*n)),arr('PolygonVertexIndex',indices,'i'),
                   node('LayerElementNormal',0,children=[node('Version',101),node('Name',''),
                        *direct,arr('Normals',read(obj['nml'],3*n))]),
                   node('LayerElementUV',0,children=[node('Version',101),node('Name','UVMap'),
                        *direct,arr('UV',(1-v if j%2 else v for j,v in enumerate(uv)))]),
                   node('Layer',0,children=[node('Version',100),*[
                       node('LayerElement',children=[node('Type',t),node('TypedIndex',0)])
                       for t in ('LayerElementNormal','LayerElementUV')]]))
        connect(geom,mesh)
        if not obj['skinned']:
            continue
        pose[mesh] = IDENTITY
        skin = add('Deformer',label,'Skin',node('Version',101),node('Link_DeformAcuracy',50.))
        connect(skin,geom)
        groups = {}
        for j,(i,w) in enumerate(zip(read(obj['skinIdx'],4*n,'H'),read(obj['skinW'],4*n))):
            if w > 0:
                verts,weights = groups.setdefault(i,([],[]))
                verts.append(j//4)
                weights.append(w)
        for i,(verts,weights) in groups.items():
            cluster = add('Deformer',bones[i]['name'],'Cluster',node('Version',100),
                          arr('Indexes',verts,'i'),arr('Weights',weights),
                          arr('Transform',inverse(world[i])),arr('TransformLink',world[i]))
            connect(cluster,skin)
            connect(ids[i],cluster)
    add('Pose','BindPose','BindPose',node('Type','BindPose'),node('Version',100),
        node('NbPoseNodes',len(pose)),*[node('PoseNode',children=[
            node('Node',uid),arr('Matrix',matrix)]) for uid,matrix in pose.items()])
    settings = properties(('UpAxis','int',1),('UpAxisSign','int',1),('FrontAxis','int',2),
                          ('FrontAxisSign','int',1),('CoordAxis','int',0),('CoordAxisSign','int',1),
                          ('UnitScaleFactor','double',100.),('TimeMode','enum',3),
                          ('TimeSpanStart','KTime',Long(0)),('TimeSpanStop','KTime',stop))
    with io.BytesIO() as f:
        f.write(b'Kaydara FBX Binary  \x00\x1a\x00'+struct.pack('<I',7400))
        write_node(f,node('FBXHeaderExtension',children=[node('FBXHeaderVersion',1003),
                   node('FBXVersion',7400),node('Creator','EXVS2MODTOOLS')]))
        write_node(f,node('GlobalSettings',children=[node('Version',1000),settings]))
        write_node(f,node('Objects',children=objects))
        write_node(f,node('Connections',children=links))
        f.write(bytes(13)+bytes.fromhex('fabcab09d0c8d466b176fb831cf7267e'))
        f.write(bytes(16-f.tell()%16)+bytes(4)+struct.pack('<I',7400)+bytes(120))
        f.write(bytes.fromhex('f85a8c6adef5d97eece90ce3758f290b'))
        with open(filename,'wb') as out:
            out.write(f.getbuffer())
    return {'frames':frames,'tracks':len(motion['nodes']),'unmatched':motion['unmatchedCount']}


def inverse(m):
    # Inverse bind matrix for a mesh authored in model space.
    rows = [list(m[i::4])+list(IDENTITY[i::4]) for i in range(4)]
    for i in range(4):
        j = max(range(i,4),key=lambda j:abs(rows[j][i]))
        rows[i],rows[j] = rows[j],rows[i]
        rows[i] = [v/rows[i][i] for v in rows[i]]
        for j in range(4):
            if j != i:
                rows[j] = [v-rows[j][i]*w for v,w in zip(rows[j],rows[i])]
    return [rows[i][j] for j in range(4,8) for i in range(4)]
