import * as THREE from 'three';
import { MMDAnimationHelper } from 'three/addons/animation/MMDAnimationHelper.js';

import { clamp, makeVirtualFS } from './utils.js';
import { PmxLoader } from './pmx/loader.js';
import { parseVmd } from './pmx/vmd.js';
import { buildBoneAnimation, buildCameraAnimation } from './pmx/clip.js';

/**
 * MMD 播放核心：模型 / 动作 / 相机 / 音频 / 物理 / 时间轴
 *
 * 解析层换成自写的 PMX 实现（js/pmx/*）：SDEF 蒙皮、UV 变形、材质/骨骼变形。
 * three 的 MMDAnimationHelper 仍然负责 混合器 + IK + 付与 + 物理 的调度。
 *
 * 时间轴策略
 *  - 有音频时：以 HTMLAudioElement.currentTime 为主时钟，保证音画不漂
 *  - 无音频时：内部累加 dt * speed
 *  - 正常帧：helper.update(delta)（推进 mixer + IK + grant + 物理）
 *  - 跳转/大幅跳变：mixer.setTime(t) + physics.reset()，然后 helper.update(0)
 *  - 变形：每帧 helper 之前 beginFrame()、之后 morph.update(time)
 */
export class MmdStage {

	constructor( viewer, { physicsAvailable = false } = {} ) {

		this.viewer = viewer;
		this.physicsAvailable = physicsAvailable;

		this.manager = new THREE.LoadingManager();

		this.loader = new PmxLoader( this.manager );
		this.loader.setCrossOrigin( 'anonymous' );

		this.vmdLoader = new THREE.FileLoader( this.manager );
		this.vmdLoader.setResponseType( 'arraybuffer' );

		this.helper = new MMDAnimationHelper( {
			afterglow: 2.0,
			sync: false,
			resetPhysicsOnLoop: true
		} );

		this.mesh = null;
		this.model = null;
		this.morphController = null;
		this.clip = null;
		this.cameraClip = null;

		this.audio = null;
		this.audioOffset = 0;      // 动作相对音频的延迟（秒）＝ MMD 的 delayTime
		this._audioStarted = false;

		this.time = 0;
		this.duration = 0;
		this.playing = false;
		this.speed = 1;
		this.loop = true;

		this.physicsOn = this.physicsAvailable;
		this.ikOn = true;
		this.grantOn = true;
		this.cameraAnimOn = true;

		this.morphs = [];
		this.skeletonHelper = null;
		this._vfs = null;
		this._pendingMotion = null;
		this._pendingCamera = null;
		this._listeners = new Set();

		this.status = '';

	}

	// ── 事件 ────────────────────────────────────────────

	on( fn ) {

		this._listeners.add( fn );
		return () => this._listeners.delete( fn );

	}

	_emit() {

		for ( const fn of this._listeners ) fn( this );

	}

	_setStatus( s ) {

		this.status = s;
		this._emit();

	}

	// ── 载入 ────────────────────────────────────────────

	/** 从“文件夹选择 / 拖入文件夹”得到的 FileList 载入模型 */
	async loadModelFromFiles( fileList ) {

		const fs = makeVirtualFS( fileList );

		if ( ! fs.modelFile ) throw new Error( '这个文件夹里没找到 .pmx / .pmd' );

		this._setStatus( '载入模型：' + fs.modelFile.name );

		// vfs 交给 loadModel：它内部先清理旧状态，再把贴图请求重定向到 blob:
		await this.loadModel( fs.urlForModel(), '', fs );

		return this.mesh;

	}

	/** 从 HTTP 路径载入（需要本地起服务器） */
	loadModel( url, resourcePath = '', vfs = null ) {

		return new Promise( ( resolve, reject ) => {

			this._disposeModel();

			if ( vfs ) {

				this._vfs = vfs;
				this.manager.setURLModifier( vfs.modifier );

			}

			this.loader.setResourcePath( resourcePath || '' );

			this.loader.load( url, ( result ) => {

				try {

					this._setupMesh( result, url );
					resolve( this.mesh );

				} catch ( e ) { reject( e ); }

			}, ( e ) => {

				if ( e && e.lengthComputable ) {

					this._setStatus( '模型 ' + Math.round( e.loaded / e.total * 100 ) + '%' );

				}

			}, ( err ) => reject( err ) );

		} );

	}

	_setupMesh( result, url ) {

		const mesh = result.mesh;

		this.mesh = mesh;
		this.model = result.model;
		this.morphController = result.morphController;
		this.modelUrl = url;

		mesh.name = ( result.model && result.model.name ) || mesh.name || 'model';
		mesh.castShadow = true;
		mesh.receiveShadow = false;
		mesh.frustumCulled = false;

		// 模型名给 UI 看：有些模型 name 是日文空壳，优先用文件名
		if ( ! mesh.name || mesh.name === 'model' ) mesh.name = url.split( '/' ).pop() || 'model';

		this.viewer.scene.add( mesh );

		// 表情表（含 CPU 侧的表情，不只是前 8 个 GPU 槽位）
		this.morphs = this.morphController
			? this.morphController.getMorphNames()
			: Object.keys( mesh.morphTargetDictionary || {} );

		// 初始摆位
		const box = new THREE.Box3().setFromObject( mesh );
		this.viewer.frameBox( box );

		this._addToHelper();
		this._recalcDuration();
		this._setStatus( '模型已载入：' + mesh.name );

		// 有排队中的动作 / 相机 就接着装
		this._flushPending();

	}

	_flushPending() {

		if ( this._pendingMotion ) {

			const pending = this._pendingMotion;
			this._pendingMotion = null;
			this.loadMotion( pending ).catch( ( e ) => console.error( e ) );

		}

		if ( this._pendingCamera ) {

			const pending = this._pendingCamera;
			this._pendingCamera = null;
			this.loadCameraVmd( pending ).catch( ( e ) => console.error( e ) );

		}

	}

	/** 把模型挂到 helper（换动作 / 开关物理都走这里，重挂后时间会被复位） */
	_addToHelper() {

		if ( ! this.mesh ) return;

		if ( this.helper.meshes.includes( this.mesh ) ) {

			this.helper.remove( this.mesh );

		}

		const params = { physics: this.physicsOn && this.physicsAvailable };

		if ( this.clip ) params.animation = this.clip;

		this.helper.add( this.mesh, params );

		this.helper.enabled.physics = params.physics;
		this.helper.enabled.ik = this.ikOn;
		this.helper.enabled.grant = this.grantOn;

		if ( this.cameraClip ) this._attachCamera();

	}

	/** 直接读一个 .vmd 并解析 */
	_readVmd( url ) {

		return new Promise( ( resolve, reject ) => {

			this.vmdLoader.load( url, ( buffer ) => {

				try {

					resolve( parseVmd( buffer ) );

				} catch ( e ) { reject( e ); }

			}, undefined, ( err ) => reject( err ) );

		} );

	}

	/** 载入动作（.vmd 可以给多个，会合并）；模型没来就先排队 */
	loadMotion( urls ) {

		const list = ( Array.isArray( urls ) ? urls : [ urls ] ).filter( Boolean );

		if ( ! list.length ) return Promise.resolve( null );

		if ( ! this.mesh ) {

			this._pendingMotion = list;
			return Promise.resolve( null );

		}

		this._setStatus( '载入动作…' );

		return Promise.all( list.map( ( url ) => this._readVmd( url ) ) ).then( ( vmds ) => {

			const merged = mergeVmd( vmds );
			const clip = buildBoneAnimation( merged, this.mesh.geometry.bones );

			this.clip = clip;

			if ( this.morphController ) this.morphController.setVmd( merged );

			const t = this.time;

			this._addToHelper();
			this._recalcDuration();
			this._hardSeek( Math.min( t, this.duration ) );

			this._setStatus( '动作已载入：' + ( clip ? clip.name : '（无对得上的骨骼）' ) );
			this._emit();

			return clip;

		} );

	}

	/** 载入相机 VMD */
	loadCameraVmd( url ) {

		if ( ! url ) return Promise.resolve( null );

		if ( ! this.mesh ) {

			this._pendingCamera = url;
			return Promise.resolve( null );

		}

		return this._readVmd( url ).then( ( vmd ) => {

			const clip = buildCameraAnimation( vmd );

			this.cameraClip = clip;
			this._attachCamera();
			this._recalcDuration();
			this._hardSeek( this.time );
			this.setCameraAnim( true );

			this._setStatus( clip ? '相机动作已载入' : '这个 VMD 里没有相机轨道' );
			this._emit();

			return clip;

		} );

	}

	_attachCamera() {

		const camera = this.viewer.camera;

		if ( this.helper.camera ) {

			try { this.helper.remove( this.helper.camera ); } catch ( e ) { /* 已经没了 */ }

		}

		if ( ! this.cameraClip ) return;

		this.helper.add( camera, { animation: this.cameraClip } );

	}

	/** 载入音频（URL 或 blob:） */
	loadAudio( url ) {

		this._disposeAudio();

		const a = new Audio();
		a.crossOrigin = 'anonymous';
		a.preload = 'auto';
		a.src = url;
		a.playbackRate = this.speed;

		a.addEventListener( 'loadedmetadata', () => {

			this._recalcDuration();
			this._emit();

		} );

		a.addEventListener( 'ended', () => {

			if ( this.loop ) {

				a.currentTime = 0;
				if ( this.playing ) a.play().catch( () => {} );

			} else {

				this.playing = false;
				this._audioStarted = false;
				this._emit();

			}

		} );

		this.audio = a;
		this._setStatus( '音频已载入' );

		return a;

	}

	setAudioOffset( seconds ) {

		this.audioOffset = Number( seconds ) || 0;
		this._recalcDuration();
		this._emit();

	}

	// ── 时间轴 ──────────────────────────────────────────

	_recalcDuration() {

		let d = 0;

		if ( this.clip && this.clip.duration ) d = Math.max( d, this.clip.duration );
		if ( this.cameraClip && this.cameraClip.duration ) d = Math.max( d, this.cameraClip.duration );

		if ( this.audio && isFinite( this.audio.duration ) ) {

			d = Math.max( d, this.audio.duration + this.audioOffset );

		}

		this.duration = d;

	}

	get hasContent() {

		return !! ( this.mesh || this.cameraClip );

	}

	play() {

		if ( ! this.hasContent ) return;

		if ( this.duration > 0 && this.time >= this.duration - 1e-3 ) this.seek( 0 );

		if ( this.audio ) {

			const t = clamp( this.time + this.audioOffset, 0, Math.max( 0, ( this.audio.duration || 0 ) - 0.03 ) );

			if ( Math.abs( this.audio.currentTime - t ) > 0.15 ) this.audio.currentTime = t;

			this.audio.playbackRate = this.speed;
			this._audioStarted = true;

			const p = this.audio.play();
			if ( p && p.catch ) p.catch( () => { this._audioStarted = false; } );

		}

		this.playing = true;
		this._emit();

	}

	pause() {

		this.playing = false;
		this._audioStarted = false;
		if ( this.audio ) this.audio.pause();
		this._emit();

	}

	toggle() {

		if ( this.playing ) this.pause();
		else this.play();

	}

	stop() {

		this.pause();
		this.seek( 0 );

	}

	seek( t ) {

		const target = clamp( t, 0, Math.max( 0, this.duration ) );

		if ( this.audio ) {

			this.audio.currentTime = clamp(
				target + this.audioOffset,
				0,
				Math.max( 0, ( this.audio.duration || 0 ) - 0.03 )
			);

		}

		this._hardSeek( target );
		this._emit();

	}

	_hardSeek( t ) {

		this.time = clamp( t, 0, Math.max( 0, this.duration ) );

		if ( this.mesh ) {

			const o = this.helper.objects.get( this.mesh );

			if ( o ) {

				if ( o.mixer ) o.mixer.setTime( this.time );

				if ( o.physics ) {

					o.physics.reset();
					if ( o.physics.warmup ) o.physics.warmup( 20 );

				}

			}

		}

		if ( this.cameraClip ) {

			const oc = this.helper.objects.get( this.viewer.camera );
			if ( oc && oc.mixer ) oc.mixer.setTime( this.time );

		}

		// 变形要在骨骼姿态落定之后采样（骨骼变形会依赖当前骨骼）
		if ( this.morphController ) {

			this.morphController.beginFrame();

		}

		// 走一帧，把 IK / Grant / 物理姿态落到骨骼上
		this.helper.update( 0 );

		if ( this.morphController ) {

			this.morphController.update( this.time );

		}

	}

	_applyTime( t ) {

		const delta = t - this.time;

		if ( delta <= 0 || delta > 0.4 ) {

			this._hardSeek( t );

		} else {

			const prev = this.time;
			this.time = t;

			if ( this.morphController ) this.morphController.beginFrame();

			this.helper.update( delta );

			if ( this.morphController ) this.morphController.update( this.time );

			void prev;

		}

	}

	/** 每帧调用 */
	tick( dt ) {

		if ( ! this.playing || ! this.hasContent ) return;

		let target;

		if ( this.audio && this._audioStarted && ! this.audio.paused ) {

			target = this.audio.currentTime + this.audioOffset;

		} else {

			target = this.time + dt * this.speed;

		}

		if ( this.duration > 0 && target >= this.duration ) {

			if ( this.loop ) {

				target = target % this.duration;

				if ( this.audio ) {

					this.audio.currentTime = clamp(
						target + this.audioOffset, 0, Math.max( 0, ( this.audio.duration || 0 ) - 0.03 )
					);

				}

				this._hardSeek( target );

			} else {

				this._applyTime( this.duration );
				this.pause();
				this._emit();

			}

			return;

		}

		this._applyTime( target );
		this._emit();

	}

	setSpeed( v ) {

		this.speed = Number( v ) || 1;
		if ( this.audio ) this.audio.playbackRate = this.speed;
		this._emit();

	}

	setLoop( on ) {

		this.loop = !! on;
		this._emit();

	}

	// ── 开关 ────────────────────────────────────────────

	setPhysics( on ) {

		const want = !! on && this.physicsAvailable;

		if ( want === this.physicsOn ) {

			this.helper.enabled.physics = want;
			return;

		}

		const t = this.time;
		this.physicsOn = want;

		if ( this.mesh ) {

			this._addToHelper();
			this._hardSeek( t );

		}

	}

	setIK( on ) {

		this.ikOn = !! on;
		this.helper.enabled.ik = this.ikOn;

	}

	setGrant( on ) {

		this.grantOn = !! on;
		this.helper.enabled.grant = this.grantOn;

	}

	setCameraAnim( on ) {

		this.cameraAnimOn = !! on && !! this.cameraClip;
		this.helper.enabled.cameraAnimation = this.cameraAnimOn;
		this.viewer.setControlsEnabled( ! this.cameraAnimOn );

		if ( ! this.cameraAnimOn && this.mesh ) {

			const box = new THREE.Box3().setFromObject( this.mesh );
			this.viewer.frameBox( box );

		}

		this._emit();

	}

	setBonesVisible( on ) {

		if ( ! this.mesh ) return;

		if ( ! this.skeletonHelper ) {

			this.skeletonHelper = new THREE.SkeletonHelper( this.mesh );
			this.skeletonHelper.material.depthTest = false;
			this.viewer.scene.add( this.skeletonHelper );

		}

		this.skeletonHelper.visible = !! on;

	}

	// ── 表情 ────────────────────────────────────────────

	/**
	 * 手动表情权重。index 为 this.morphs 的下标（MorphController 暴露的顺序），
	 * 与 GPU 槽位无关，所以第 9 个之后的 CPU 表情也能推。
	 */
	setMorph( index, weight ) {

		if ( ! this.morphController ) return;

		const name = this.morphs[ Number( index ) ];
		if ( ! name ) return;

		this.morphController.setManualWeight( name, clamp( Number( weight ) || 0, 0, 1 ) );

	}

	resetMorphs() {

		if ( this.morphController ) this.morphController.resetManual();

	}

	// ── 统计 / 清理 ─────────────────────────────────────

	frameModel() {

		if ( ! this.mesh ) return;

		const box = new THREE.Box3().setFromObject( this.mesh );
		this.viewer.frameBox( box );

	}

	stats() {

		const m = this.mesh;
		const geo = m && m.geometry;

		let sdef = 0;

		if ( geo && geo.userData.pmx ) sdef = geo.userData.pmx.sdefVertexCount || 0;

		return {
			name: m ? ( m.name || '模型' ) : '—',
			verts: geo ? geo.attributes.position.count.toLocaleString() : '—',
			materials: m && m.material ? ( Array.isArray( m.material ) ? m.material.length : 1 ) : '—',
			bones: m && m.skeleton ? m.skeleton.bones.length : '—',
			morphs: this.morphs.length,
			sdef: sdef ? sdef.toLocaleString() : '—'
		};

	}

	_disposeModel() {

		if ( this.mesh ) {

			try { this.helper.remove( this.mesh ); } catch ( e ) { /* ignore */ }

			this.viewer.scene.remove( this.mesh );

			this.mesh.traverse( ( o ) => {

				if ( ! o.isMesh ) return;

				if ( o.geometry ) o.geometry.dispose();

				const mats = Array.isArray( o.material ) ? o.material : [ o.material ];

				for ( const mat of mats ) {

					if ( ! mat ) continue;

					for ( const key in mat ) {

						const v = mat[ key ];
						if ( v && v.isTexture ) v.dispose();

					}

					mat.dispose();

				}

			} );

			this.mesh = null;

		}

		if ( this.skeletonHelper ) {

			this.viewer.scene.remove( this.skeletonHelper );
			this.skeletonHelper.dispose && this.skeletonHelper.dispose();
			this.skeletonHelper = null;

		}

		this.model = null;
		this.morphController = null;
		this.clip = null;
		this.cameraClip = null;
		this.morphs = [];
		this.duration = 0;
		this.time = 0;

		if ( this._vfs ) { this._vfs.dispose(); this._vfs = null; }
		this.manager.setURLModifier( ( u ) => u );

	}

	_disposeAudio() {

		if ( ! this.audio ) return;

		const url = this.audio.src;
		this.audio.pause();
		this.audio.removeAttribute( 'src' );
		this.audio.load();
		if ( url.startsWith( 'blob:' ) ) URL.revokeObjectURL( url );
		this.audio = null;
		this._audioStarted = false;

	}

	dispose() {

		this.pause();
		this._disposeModel();
		this._disposeAudio();
		this._listeners.clear();

	}

}

/** 多个 VMD 合并（动作叠加：帧号相同的后写优先由 build 里的排序决定） */
function mergeVmd( list ) {

	const out = {
		format: 'vmd',
		modelName: '',
		duration: 0,
		motions: [],
		morphs: [],
		cameras: [],
		lights: [],
		shadows: [],
		ikFrames: []
	};

	for ( let i = 0; i < list.length; i ++ ) {

		const vmd = list[ i ];
		if ( ! vmd ) continue;

		out.motions.push( ...vmd.motions );
		out.morphs.push( ...vmd.morphs );
		out.cameras.push( ...vmd.cameras );
		out.lights.push( ...( vmd.lights || [] ) );
		out.shadows.push( ...( vmd.shadows || [] ) );
		out.ikFrames.push( ...( vmd.ikFrames || [] ) );
		out.duration = Math.max( out.duration, vmd.duration || 0 );
		if ( ! out.modelName ) out.modelName = vmd.modelName || '';

	}

	return out;

}
