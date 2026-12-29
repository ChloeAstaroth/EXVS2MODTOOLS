"""Executed by Blender in background mode with a temporary source file."""
import json
import sys
import bpy
from mathutils import Matrix

source, output = sys.argv[sys.argv.index('--')+1:]
bpy.ops.wm.read_factory_settings(use_empty=True)
if source.lower().endswith('.fbx'):
    bpy.ops.import_scene.fbx(filepath=source, use_anim=False)
else:
    bpy.ops.wm.collada_import(filepath=source)
meshes = []
for obj in bpy.context.scene.objects:
    if obj.type != 'MESH':
        continue
    mesh = obj.data
    mesh.calc_loop_triangles()
    matrix = obj.matrix_world
    normal_matrix = matrix.to_3x3().inverted_safe().transposed()
    uv = mesh.uv_layers.active
    groups = {}
    for tri in mesh.loop_triangles:
        part = groups.setdefault(tri.material_index, dict(name=obj.name, vertices=[], indices=[]))
        lookup = part.setdefault('lookup', {})
        for li in (reversed(tri.loops) if matrix.determinant()<0 else tri.loops):
            loop = mesh.loops[li]
            vertex = mesh.vertices[loop.vertex_index]
            pos = matrix @ vertex.co
            normal = (normal_matrix @ loop.normal).normalized()
            coords = tuple(uv.data[li].uv) if uv else (0,0)
            key = (vertex.index, tuple(normal), coords)
            if key not in lookup:
                lookup[key] = len(lookup)
                weights = {obj.vertex_groups[g.group].name:g.weight for g in vertex.groups if g.weight>0}
                part['vertices'].append([list(pos),list(normal),coords,weights])
            part['indices'].append(lookup[key])
    for idx,part in groups.items():
        del part['lookup']
        if len(groups)>1:
            part['name'] += '_'+str(idx)
        meshes.append(part)
with open(output,'w',encoding='utf8') as f:
    json.dump(dict(meshes=meshes,bones=sum(len(a.bones) for a in bpy.data.armatures)),f,allow_nan=False)
