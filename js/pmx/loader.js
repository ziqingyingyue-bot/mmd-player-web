/**
 * PMX 加载器（替代 THREE.MMDLoader 的模型部分）。
 *
 * 保留 three 的物理 / IK / 付与 / 混合器（MMDPhysics、CCDIKSolver、MMDAnimationHelper），
 * 只把「解析 + 几何 + 材质 + 动画」换成自己实现，从而补上：
 *   - SDEF 蒙皮（官方只做线性混合）
 *   - UV 变形、（可选的）材质 / 骨骼变形
 *   - PMX 2.1 的额外 UV 通道、球面贴图附带 uv 模式
 */

import {
	Bone,
	FileLoader,
	Loader,
	LoaderUtils,
	SkinnedMesh,
	Skeleton,
	TextureLoader
} from 'three';

import { parsePmx } from './pmx.js';
import { parseVmd } from './vmd.js';
import { buildGeometry } from './geometry.js';
import { buildMaterials } from './material.js';
import { attachSdef } from './sdef.js';
import { MorphController } from './morph.js';
import { buildBoneAnimation, buildCameraAnimation } from './clip.js';
import { normalizeTextureName, resolveUrl, extractBaseUrl } from './path.js';

export class PmxLoader extends Loader {

	constructor( manager ) {

		super( manager );

		this.crossOrigin = 'anonymous';
		this.resourcePath = '';
		this.textureLoader = new TextureLoader( this.manager );
		this.textureLoader.setCrossOrigin( this.crossOrigin );
		this.textureCache = new Map();
		this.builtinToonPath = ''; // 找不到自带 toon 就用内置色阶

	}

	setCrossOrigin( value ) {

		this.crossOrigin = value;
		this.textureLoader.setCrossOrigin( value );
		return this;

	}

	setResourcePath( value ) {

		this.resourcePath = value;
		return this;

	}

	setBuiltinToonPath( value ) {

		this.builtinToonPath = value;
		return this;

	}

	// ── 读取 ───────────────────────────────────────────────

	load( url, onLoad, onProgress, onError ) {

		const scope = this;
		const loader = new FileLoader( this.manager );
		loader.setPath( this.path );
		loader.setResponseType( 'arraybuffer' );
		loader.setRequestHeader( this.requestHeader );
		loader.setWithCredentials( this.withCredentials );

		loader.load( url, function ( buffer ) {

			let result;

			try {

				result = scope.parse( buffer, LoaderUtils.extractUrlBase( url ), onProgress );

			} catch ( e ) {

				if ( onError ) onError( e );
				else console.error( e );
				scope.manager.itemError( url );
				return;

			}

			if ( onLoad ) onLoad( result );
			scope.manager.itemEnd( url );

		}, onProgress, onError );

		scope.manager.itemStart( url );

	}

	loadWithAnimation( modelUrl, vmdUrl, onLoad, onProgress, onError ) {

		const scope = this;

		this.load( modelUrl, function ( result ) {

			const vmdLoader = new FileLoader( scope.manager );
			vmdLoader.setResponseType( 'arraybuffer' );
			vmdLoader.setPath( scope.path );

			vmdLoader.load( vmdUrl, function ( motionBuffer ) {

				const vmd = parseVmd( motionBuffer );
				const animation = buildBoneAnimation( vmd, result.geometry.bones );

				if ( result.morphController ) result.morphController.setVmd( vmd );

				if ( onLoad ) onLoad( { mesh: result.mesh, animation, vmd } );

			}, onProgress, onError );

		}, onProgress, onError );

		return this;

	}

	// ── 解析 ───────────────────────────────────────────────

	/**
	 * @param {ArrayBuffer} buffer
	 * @param {string} resourcePath 贴图根目录
	 * @param {function} [onProgress]
	 * @returns {{mesh: SkinnedMesh, model: Object, morphController: MorphController}}
	 */
	parse( buffer, resourcePath = '', onProgress ) {

		this.resourcePath = resourcePath;

		const model = parsePmx( buffer );
		const { geometry, morphInfo } = buildGeometry( model );

		const materials = buildMaterials( model, {
			textureLoader: this.textureLoader,
			resolveTexture: ( index ) => this._resolveTexture( model, index ),
			resolveToon: ( material ) => this._resolveToon( model, material ),
			detectTransparency: ( image ) => this._hasAlpha( image ),
			anisotropy: 4
		} );

		if ( geometry.userData.pmx && geometry.userData.pmx.hasSdef ) {

			for ( let i = 0; i < materials.length; i ++ ) attachSdef( materials[ i ] );

		}

		const mesh = new SkinnedMesh( geometry, materials );
		mesh.castShadow = true;
		mesh.receiveShadow = true;
		mesh.frustumCulled = false;

		const skeleton = new Skeleton( initBones( mesh ) );
		mesh.bind( skeleton );

		// reluxuri：morphTargetInfluences / morphTargetDictionary
		mesh.updateMorphTargets();

		const morphController = new MorphController( mesh, model, morphInfo );

		mesh.userData.MMD = {
			model,
			morphController,
			hasSdef: geometry.userData.pmx.hasSdef,
			sdefVertexCount: geometry.userData.pmx.sdefVertexCount
		};

		if ( onProgress ) onProgress( { loaded: 1, total: 1 } );

		return { mesh, model, morphController };

	}

	// ── 贴图解析 ───────────────────────────────────────────

	_resolveTexture( model, index ) {

		if ( index < 0 || index >= model.textures.length ) return null;

		const name = normalizeTextureName( model.textures[ index ] );
		if ( ! name ) return null;

		const url = resolveUrl( encodeURI( name ), this.resourcePath );

		return { url, name };

	}

	_resolveToon( model, material ) {

		if ( material.toonReference === 1 ) {

			// 共用 toon：模型里通常不带这些贴图，缺失就用内置色阶
			const index = Math.min( 9, Math.max( 0, material.toonValue ) );
			const fileName = 'toon' + ( '0' + ( index + 1 ) ).slice( - 2 ) + '.bmp';
			if ( ! this.builtinToonPath ) return null;

			return {
				url: resolveUrl( fileName, extractBaseUrl( this.builtinToonPath ) ),
				name: fileName,
				isDefault: true
			};

		}

		// 贴图模式：toonValue 是贴图表索引
		const info = this._resolveTexture( model, material.toonValue );
		if ( ! info ) return null;

		return { url: info.url, name: info.name, isDefault: false };

	}

	_hasAlpha( image ) {

		if ( ! image || ! image.width || ! image.height ) return false;
		if ( typeof document === 'undefined' ) return false;

		try {

			const canvas = document.createElement( 'canvas' );
			canvas.width = Math.min( image.width, 256 );
			canvas.height = Math.min( image.height, 256 );

			const ctx = canvas.getContext( '2d' );
			ctx.drawImage( image, 0, 0, canvas.width, canvas.height );

			const data = ctx.getImageData( 0, 0, canvas.width, canvas.height ).data;

			for ( let i = 3; i < data.length; i += 4 ) {

				if ( data[ i ] < 255 ) return true;

			}

		} catch ( e ) {

			return false;

		}

		return false;

	}

}

/** 与官方 initBones 相同：按几何体的骨骼表重建层级 */
function initBones( mesh ) {

	const geometry = mesh.geometry;
	const bones = [];

	const list = geometry.bones || [];

	for ( let i = 0; i < list.length; i ++ ) {

		const gbone = list[ i ];
		const bone = new Bone();

		bones.push( bone );

		bone.name = gbone.name;
		bone.position.fromArray( gbone.pos );
		bone.quaternion.fromArray( gbone.rotq );

		if ( gbone.scl !== undefined ) bone.scale.fromArray( gbone.scl );

	}

	for ( let i = 0; i < list.length; i ++ ) {

		const gbone = list[ i ];

		if ( gbone.parent !== - 1 && gbone.parent !== null && bones[ gbone.parent ] !== undefined ) {

			bones[ gbone.parent ].add( bones[ i ] );

		} else {

			mesh.add( bones[ i ] );

		}

	}

	mesh.updateMatrixWorld( true );

	return bones;

}

export { buildBoneAnimation, buildCameraAnimation };
