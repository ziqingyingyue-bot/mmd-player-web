#!/usr/bin/env python3
"""
生成测试用的最小 PMX / VMD 文件（不需要任何第三方库）。

产物放在 test/fixtures/ ：
  tri.pmx    3 顶点 / 1 三角形 / 2 骨骼 / 1 材质 / 2 变形
             顶点 0 = BDEF1，顶点 1 = BDEF2，顶点 2 = SDEF
             变形 0 = 顶点变形 (smile)，变形 1 = UV 变形 (uvtest)
  motion.vmd 骨骼 2 帧、变形 1 帧、相机 2 帧

索引宽度故意混用（贴图 1 字节 / 顶点 2 字节 / 骨骼 2 字节 / 变形 1 字节），
这样解析器里 index(size) 的每条分支都会被真正跑到。
"""

import os
import struct

OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures')


def f32(*values):
    return struct.pack('<' + 'f' * len(values), *values)


def u32(v):
    return struct.pack('<I', v)


def i32(v):
    return struct.pack('<i', v)


def u16(v):
    return struct.pack('<H', v)


def u8(v):
    return struct.pack('<B', v)


def i8(v):
    return struct.pack('<b', v)


def text(s):
    b = s.encode('utf-8')
    return i32(len(b)) + b


def fixed(s, size):
    b = s.encode('ascii')[:size]
    return b + b'\0' * (size - len(b))


def build_pmx():
    out = bytearray()

    # ── 头 ────────────────────────────────────────────────
    out += b'PMX '
    out += f32(2.0)
    out += u8(8)
    # encoding=UTF8, extraUv=0, vertex=2, texture=1, material=1, bone=2, morph=1, rigid=1
    out += bytes([1, 0, 2, 1, 1, 2, 1, 1])

    out += text('tri')      # name
    out += text('tri')      # nameEn
    out += text('fixture')  # comment
    out += text('fixture')

    # ── 顶点 ──────────────────────────────────────────────
    verts = bytearray()

    # v0: BDEF1 → bone 0
    verts += f32(0.0, 0.0, 0.0) + f32(0.0, 0.0, 1.0) + f32(0.0, 0.0) + u8(0) + struct.pack('<h', 0)
    verts += f32(1.0)  # edgeScale

    # v1: BDEF2 → bone 0/1 各一半
    verts += f32(1.0, 0.0, 0.0) + f32(0.0, 0.0, 1.0) + f32(1.0, 0.0) + u8(1)
    verts += struct.pack('<hh', 0, 1) + f32(0.5)
    verts += f32(1.0)

    # v2: SDEF → bone 0/1，带 C / R0 / R1
    verts += f32(0.0, 1.0, 0.0) + f32(0.0, 0.0, 1.0) + f32(0.0, 1.0) + u8(3)
    verts += struct.pack('<hh', 0, 1) + f32(0.5)
    verts += f32(0.0, 0.5, 0.0)      # C
    verts += f32(0.1, 0.0, 0.0)      # R0
    verts += f32(-0.1, 0.0, 0.0)     # R1
    verts += f32(1.0)

    out += i32(3) + verts

    # ── 面 ────────────────────────────────────────────────
    out += i32(3)
    out += struct.pack('<HHH', 0, 1, 2)

    # ── 贴图表 ────────────────────────────────────────────
    out += i32(1) + text('tex.png')

    # ── 材质 ──────────────────────────────────────────────
    out += i32(1)
    out += text('mat') + text('mat')
    out += f32(1.0, 1.0, 1.0, 1.0)   # diffuse
    out += f32(0.0, 0.0, 0.0)        # specular
    out += f32(5.0)                  # specularShininess
    out += f32(0.5, 0.5, 0.5)        # ambient
    out += u8(0x01 | 0x04 | 0x10)    # doubleSide | castShadow | drawEdge
    out += f32(0.0, 0.0, 0.0, 1.0)   # edgeColor
    out += f32(1.0)                  # edgeSize
    out += i8(0)                     # textureIndex
    out += i8(-1)                    # environmentIndex
    out += u8(0)                     # environmentBlendMode
    out += u8(1) + i8(0)             # toonReference=内置, toonValue=0
    out += text('')                  # memo
    out += i32(3)                    # surfaceCount

    # ── 骨骼 ──────────────────────────────────────────────
    out += i32(2)

    # root：TAIL_IS_INDEX
    out += text('root') + text('root')
    out += f32(0.0, 0.0, 0.0)
    out += struct.pack('<h', -1)     # parent
    out += i32(0)                    # layer
    out += u16(0x0001)               # tail is index
    out += struct.pack('<h', 1)      # tailIndex

    # child：TAIL_IS_INDEX | ROTATE_APPEND（付与 root 0.5）
    out += text('child') + text('child')
    out += f32(0.0, 1.0, 0.0)
    out += struct.pack('<h', 0)      # parent = root
    out += i32(0)
    out += u16(0x0001 | 0x0100)
    out += struct.pack('<h', 0)      # tailIndex
    out += struct.pack('<h', 0)      # grant parentIndex = root
    out += f32(0.5)                  # grant ratio

    # ── 变形 ──────────────────────────────────────────────
    out += i32(2)

    # smile：顶点变形，推 v0
    out += text('smile') + text('smile') + u8(4) + u8(1) + i32(1)
    out += struct.pack('<H', 0) + f32(0.0, 0.1, 0.0)

    # uvtest：UV 变形，推 v1 的 uv0
    out += text('uvtest') + text('uvtest') + u8(4) + u8(3) + i32(1)
    out += struct.pack('<H', 1) + f32(0.1, 0.0, 0.0, 0.0)

    # ── 显示枠 / 刚体 / 关节 ──────────────────────────────
    out += i32(1)                    # 1 个显示枠
    out += text('Root') + text('Root') + u8(0) + i32(0)

    out += i32(0)                    # 刚体
    out += i32(0)                    # 关节

    return bytes(out)


def build_vmd():
    out = bytearray()

    out += fixed('Vocaloid Motion Data 0002', 30)
    out += fixed('tri', 20)

    # ── 骨骼帧：child 两帧（0 / 30），插值用线性（全 0）────────
    out += u32(2)

    for frame, pos, quat in ((0, (0.0, 0.0, 0.0), (0.0, 0.0, 0.0, 1.0)),
                             (30, (0.5, 0.0, 0.0), (0.0, 0.0, 0.0, 1.0))):
        out += fixed('child', 15)
        out += u32(frame)
        out += f32(*pos)
        out += f32(*quat)
        out += bytes(64)             # 插值块全 0 → 线性

    # ── 变形帧：smile @15 = 0.8 ───────────────────────────
    out += u32(1)
    out += fixed('smile', 15) + u32(15) + f32(0.8)

    # ── 相机帧：两帧，距离 35 → 20 ───────────────────────
    out += u32(2)

    for frame, distance, target, rot, fov in ((0, 35.0, (0.0, 10.0, 0.0), (0.0, 0.0, 0.0), 30),
                                              (30, 20.0, (0.0, 12.0, 0.0), (0.1, 0.2, 0.0), 45)):
        out += u32(frame)
        out += f32(distance)
        out += f32(*target)
        out += f32(*rot)
        out += bytes(24)             # 相机插值块
        out += u32(fov)
        out += u8(1)                 # perspective

    out += u32(0)                    # 灯光
    out += u32(0)                    # 阴影
    out += u32(0)                    # IK

    return bytes(out)


def build_vmd_bezier():
    """一帧到一帧的位移，插值块故意给强缓入，用来验证贝塞尔求值。"""
    out = bytearray()

    out += fixed('Vocaloid Motion Data 0002', 30)
    out += fixed('tri', 20)

    out += u32(2)

    # 只给 X 通道做强缓入：x1=0.9 x2=0.9 y1=0.1 y2=0.1
    interp = bytearray(64)
    interp[0] = 114
    interp[8] = 114
    interp[4] = 13
    interp[12] = 13

    for frame, x in ((0, 0.0), (30, 1.0)):
        out += fixed('child', 15)
        out += u32(frame)
        out += f32(x, 0.0, 0.0)
        out += f32(0.0, 0.0, 0.0, 1.0)
        out += bytes(interp)

    out += u32(0)   # 变形
    out += u32(0)   # 相机
    out += u32(0)   # 灯光
    out += u32(0)   # 阴影
    out += u32(0)   # IK

    return bytes(out)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)

    pmx = os.path.join(OUT_DIR, 'tri.pmx')
    with open(pmx, 'wb') as f:
        f.write(build_pmx())

    vmd = os.path.join(OUT_DIR, 'motion.vmd')
    with open(vmd, 'wb') as f:
        f.write(build_vmd())

    bez = os.path.join(OUT_DIR, 'motion_bezier.vmd')
    with open(bez, 'wb') as f:
        f.write(build_vmd_bezier())

    for path in (pmx, vmd, bez):
        print('wrote', path, os.path.getsize(path), 'bytes')


if __name__ == '__main__':
    main()
