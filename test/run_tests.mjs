/**
 * 无浏览器的自测：
 *   node --import ./test/setup.mjs test/run_tests.mjs
 *
 * three 用 --import 的解析钩子指到本机 build/three.module.js（THREE_MODULE 环境变量）。
 * 覆盖：PMX 解析（含 SDEF / 索引宽度 / 左右手转换）、几何构建、材质参数、
 *       VMD → 骨骼/相机轨道的贝塞尔求值、MorphController 的顶点与 UV 变形、
 *       PmxLoader.parse 的端到端组装。
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { SkinnedMesh } from 'three';

import { parsePmx } from '../js/pmx/pmx.js';
import { parseVmd } from '../js/pmx/vmd.js';
import { buildGeometry } from '../js/pmx/geometry.js';
import { buildMaterials } from '../js/pmx/material.js';
import { attachSdef } from '../js/pmx/sdef.js';
import { buildBoneAnimation, buildCameraAnimation } from '../js/pmx/clip.js';
import { MorphController } from '../js/pmx/morph.js';
import { PmxLoader } from '../js/pmx/loader.js';

const here = fileURLToPath( new URL( '.', import.meta.url ) );
const pmxBuffer = readFileSync( here + 'fixtures/tri.pmx' );
const vmdBuffer = readFileSync( here + 'fixtures/motion.vmd' );
const bezierBuffer = readFileSync( here + 'fixtures/motion_bezier.vmd' );

let failed = 0;
let passed = 0;

function check( name, fn ) {

	try {

		fn();
		passed ++;
		console.log( '  ok   ' + name );

	} catch ( e ) {

		failed ++;
		console.log( '  FAIL ' + name );
		console.log( '       ' + e.message );

	}

}

function eq( actual, expected, label ) {

	if ( actual !== expected ) {

		throw new Error( ( label || '' ) + ': 期望 ' + expected + '，实际 ' + actual );

	}

}

function near( actual, expected, eps, label ) {

	if ( ! ( Math.abs( actual - expected ) <= ( eps || 1e-6 ) ) ) {

		throw new Error( ( label || '' ) + ': 期望 ≈' + expected + '，实际 ' + actual );

	}

}

// ── PMX ──────────────────────────────────────────────────
const model = parsePmx( new Uint8Array( pmxBuffer ).buffer );

console.log( 'PMX' );

check( '头部与名称', () => {

	near( model.version, 2.0, 1e-6, 'version' );
	eq( model.name, 'tri', 'name' );
	eq( model.metadata.globals.boneIndexSize, 2, 'boneIndexSize' );
	eq( model.metadata.globals.textureIndexSize, 1, 'textureIndexSize' );

} );

check( '顶点数 / 变形类型统计', () => {

	eq( model.vertices.length, 3, '顶点数' );
	eq( model.metadata.skinDeformTypes.BDEF1, 1, 'BDEF1' );
	eq( model.metadata.skinDeformTypes.BDEF2, 1, 'BDEF2' );
	eq( model.metadata.skinDeformTypes.SDEF, 1, 'SDEF' );

} );

check( 'SDEF 顶点带 C / R0 / R1', () => {

	const v = model.vertices[ 2 ];
	eq( v.deformType, 3, 'deformType' );
	near( v.sdef.c[ 1 ], 0.5, 1e-6, 'sdef.c.y' );
	near( v.sdef.r0[ 0 ], 0.1, 1e-6, 'sdef.r0.x' );
	near( v.boneWeights[ 0 ], 0.5, 1e-6, 'boneWeights[0]' );

} );

check( '左右手转换（z 取反 / 绕序互换）', () => {

	near( model.vertices[ 0 ].normal[ 2 ], - 1, 1e-6, 'normal.z' );
	near( model.vertices[ 2 ].sdef.r0[ 0 ], 0.1, 1e-6, 'r0.x 不受镜像影响' );
	eq( model.indices[ 0 ], 2, '首个索引' );
	eq( model.indices[ 2 ], 0, '末个索引' );

} );

check( '材质 toon 模式', () => {

	const m = model.materials[ 0 ];
	eq( m.toonReference, 1, 'toonReference' );
	eq( m.toonValue, 0, 'toonValue' );
	eq( m.textureIndex, 0, 'textureIndex' );
	eq( m.surfaceCount, 3, 'surfaceCount' );

} );

check( '骨骼付与', () => {

	eq( model.bones.length, 2, '骨骼数' );
	const child = model.bones[ 1 ];
	eq( child.parentIndex, 0, 'parentIndex' );
	eq( child.grant.parentIndex, 0, 'grant.parentIndex' );
	near( child.grant.ratio, 0.5, 1e-6, 'grant.ratio' );
	eq( child.grant.affectRotation, true, 'affectRotation' );

} );

// ── 几何 ─────────────────────────────────────────────────
const { geometry, morphInfo } = buildGeometry( model );

console.log( 'GEOMETRY' );

check( '基础属性', () => {

	eq( geometry.attributes.position.count, 3, '顶点' );
	eq( geometry.attributes.skinIndex.count, 3, 'skinIndex' );
	eq( geometry.attributes.skinWeight.count, 3, 'skinWeight' );
	eq( geometry.index.count, 3, '索引' );

} );

check( 'SDEF 属性', () => {

	eq( geometry.userData.pmx.hasSdef, true, 'hasSdef' );
	eq( geometry.userData.pmx.sdefVertexCount, 1, 'sdefVertexCount' );
	near( geometry.attributes.aSdefW.getX( 2 ), 1, 1e-6, 'aSdefW[2]' );
	near( geometry.attributes.aSdefW.getX( 0 ), 0, 1e-6, 'aSdefW[0]' );

} );

check( 'morph 目标与相对模式', () => {

	eq( geometry.morphAttributes.position.length, 1, 'GPU 顶点变形数' );
	eq( geometry.morphTargetsRelative, true, 'morphTargetsRelative' );
	eq( morphInfo.uvMorphs.length, 1, 'UV 变形数' );
	eq( morphInfo.uvMorphs[ 0 ].name, 'uvtest', 'UV 变形名' );
	eq( morphInfo.gpuMorphIndices[ 0 ], 0, 'GPU 槽位 = smile' );

} );

check( 'userData.MMD 结构', () => {

	const u = geometry.userData.MMD;
	eq( Array.isArray( u.bones ), true, 'bones' );
	eq( Array.isArray( u.iks ), true, 'iks' );
	eq( Array.isArray( u.grants ), true, 'grants' );
	eq( u.format, 'pmx', 'format' );
	eq( u.bones[ 1 ].pos[ 1 ], 1, 'bones[1].pos.y' );

} );

// ── 材质 ─────────────────────────────────────────────────
const materials = buildMaterials( model, {
	textureLoader: null,
	resolveTexture: () => null,
	resolveToon: () => null,
	detectTransparency: () => false,
	anisotropy: 1
} );

console.log( 'MATERIAL' );

check( '材质参数', () => {

	eq( materials.length, 1, '数量' );

	const m = materials[ 0 ];
	eq( m.isMeshToonMaterial, true, 'MeshToonMaterial' );
	near( m.opacity, 1, 1e-6, 'opacity' );

	const outline = m.userData.outlineParameters;
	eq( !! outline, true, 'outlineParameters' );
	near( outline.thickness, 1 / 300, 1e-9, 'thickness' );
	eq( outline.visible, true, 'outline visible' );
	eq( !! m.gradientMap, true, 'gradientMap' );

} );

check( 'SDEF 着色器替换', () => {

	const m = materials[ 0 ];
	attachSdef( m );
	eq( m.userData.MMD.shaderHooks.length, 1, 'hook 数量' );
	eq( typeof m.onBeforeCompile, 'function', 'onBeforeCompile' );

} );

// ── VMD / 动画 ───────────────────────────────────────────
const vmd = parseVmd( new Uint8Array( vmdBuffer ).buffer );

console.log( 'VMD' );

check( '解析结果', () => {

	eq( vmd.motions.length, 2, 'motions' );
	eq( vmd.morphs.length, 1, 'morphs' );
	eq( vmd.cameras.length, 2, 'cameras' );
	eq( vmd.motions[ 1 ].boneName, 'child', 'boneName' );
	near( vmd.duration, 1.0, 1e-6, 'duration' );

} );

const clip = buildBoneAnimation( vmd, geometry.userData.MMD.bones );

check( '骨骼轨道', () => {

	eq( clip.tracks.length, 2, '轨道数' );

	const pos = clip.tracks.find( ( t ) => t.name.endsWith( '.position' ) );
	eq( pos.name, '.bones[child].position', '轨道名' );
	eq( pos.times[ 1 ], 1.0, '末帧时间' );
	near( pos.values[ 3 ], 0.5, 1e-6, '末帧 x = base 0 + 0.5' );
	near( pos.values[ 4 ], 1.0, 1e-6, '末帧 y = base 1（位置即相对父骨骼的偏移）' );

} );

check( '线性轨道的求值', () => {

	const pos = clip.tracks.find( ( t ) => t.name.endsWith( '.position' ) );
	const out = pos.createInterpolant().evaluate( 0.5 );
	near( out[ 0 ], 0.25, 1e-5, '中点 x' );

} );

const cameraClip = buildCameraAnimation( vmd );

check( '相机轨道', () => {

	eq( cameraClip.tracks.length, 4, '轨道数' );
	eq(
		cameraClip.tracks.map( ( t ) => t.name ).join( ',' ),
		'target.position,.quaternion,.position,.fov',
		'轨道名'
	);

	let fov = null;
	for ( const t of cameraClip.tracks ) if ( t.name === '.fov' ) fov = t;
	eq( fov.values[ 0 ], 30, '首帧 fov' );
	eq( fov.values[ 1 ], 45, '末帧 fov' );

} );

// ── 贝塞尔插值 ───────────────────────────────────────────
const bezierVmd = parseVmd( new Uint8Array( bezierBuffer ).buffer );
const bezierClip = buildBoneAnimation( bezierVmd, geometry.userData.MMD.bones );

check( '贝塞尔插值被挂到轨道上', () => {

	const pos = bezierClip.tracks.find( ( t ) => t.name.endsWith( '.position' ) );
	const interp = pos.createInterpolant();

	eq( interp.constructor.name, 'CubicBezierInterpolation', 'interpolant 类型' );
	near( pos.values[ 3 ], 1.0, 1e-6, '末帧仍是 1.0' );

	const out = interp.evaluate( 0.5 );

	if ( ! ( out[ 0 ] < 0.25 - 0.02 ) ) {

		throw new Error( '强缓入的中点半程应明显低于线性，实际 ' + out[ 0 ] );

	}

} );

// ── MorphController ──────────────────────────────────────
const mesh = new SkinnedMesh( geometry, materials[ 0 ] );
mesh.updateMorphTargets();

const controller = new MorphController( mesh, model, morphInfo );
controller.setVmd( vmd );

console.log( 'MORPH' );

check( '表情列表', () => {

	eq( controller.getMorphNames().join( ',' ), 'smile,uvtest', '名称' );

} );

check( '顶点变形按 VMD 采样', () => {

	controller.beginFrame();
	controller.update( 0.5 );              // vmd: 第 15 帧 = 0.8
	near( mesh.morphTargetInfluences[ 0 ], 0.8, 1e-5, 'weight' );

	// 第一个关键帧之前按 MMD 的平延处理
	controller.beginFrame();
	controller.update( 0 );
	near( mesh.morphTargetInfluences[ 0 ], 0.8, 1e-5, '首帧前取第一个关键帧的值' );

} );

check( 'UV 变形写入 uv 属性', () => {

	const uv = geometry.attributes.uv;
	const before = uv.getX( 1 );

	controller.setManualWeight( 'uvtest', 0.5 );   // VMD 里没有 uvtest，用滑块推
	controller.beginFrame();
	controller.update( 0 );
	near( uv.getX( 1 ) - before, 0.05, 1e-5, 'uv.x 偏移 = 0.1 × 0.5' );

	controller.resetManual();
	controller.beginFrame();
	controller.update( 0 );
	near( uv.getX( 1 ), before, 1e-5, '复位' );

} );

check( '手动权重覆盖 VMD', () => {

	controller.setManualWeight( 'smile', 0.3 );
	controller.beginFrame();
	controller.update( 0.5 );
	near( mesh.morphTargetInfluences[ 0 ], 0.3, 1e-5, '手动值' );
	controller.resetManual();

} );

// ── 加载器端到端（贴图用假的 TextureLoader）─────────────
const loader = new PmxLoader();
loader.textureLoader = {
	setCrossOrigin() {},
	load( url, onLoad ) {

		if ( onLoad ) onLoad( { image: { width: 2, height: 2 }, needsUpdate: false } );
		return { isTexture: true };

	}
};

console.log( 'LOADER' );

check( 'PmxLoader.parse 组装出可渲染的 SkinnedMesh', () => {

	const result = loader.parse( new Uint8Array( pmxBuffer ).buffer, '' );

	eq( result.mesh.isSkinnedMesh, true, 'isSkinnedMesh' );
	eq( result.mesh.skeleton.bones.length, 2, '骨骼数' );
	eq( result.mesh.skeleton.bones[ 1 ].name, 'child', '骨骼名' );
	eq( result.mesh.geometry.userData.MMD.format, 'pmx', 'userData.MMD' );
	eq( result.mesh.userData.MMD.hasSdef, true, 'hasSdef' );
	eq( !! result.mesh.userData.MMD.morphController, true, 'morphController' );
	eq( result.mesh.morphTargetInfluences.length, 1, 'GPU 表情槽位' );
	const mat = Array.isArray( result.mesh.material ) ? result.mesh.material[ 0 ] : result.mesh.material;
	eq( !! mat.userData.outlineParameters, true, 'outline 参数' );
	eq( result.model.name, 'tri', 'model.name' );

	const root = result.mesh.skeleton.bones[ 0 ];
	eq( root.children.length, 1, 'root 的子骨骼数' );
	eq( root.children[ 0 ].name, 'child', 'child 挂在 root 下' );

} );

// ── 结果 ─────────────────────────────────────────────────
console.log( '' );
console.log( passed + ' passed, ' + failed + ' failed' );
process.exit( failed ? 1 : 0 );
