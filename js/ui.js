import { fmtTime, RE_MODEL, RE_VMD, RE_AUDIO } from './utils.js';

const $ = ( id ) => document.getElementById( id );

/**
 * 面板 / 时间轴 / 拖放，全部手写绑定，不依赖框架
 */
export class UI {

	constructor( viewer, stage ) {

		this.viewer = viewer;
		this.stage = stage;

		this._seekLock = 0;
		this._morphKey = '';
		this._lastStatus = '';

		this._bindPickers();
		this._bindDrop();
		this._bindRender();
		this._bindTimeline();
		this._bindKeyboard();
		this._bindMorph();
		this._bindChrome();

		stage.on( () => this.refresh() );

	}

	// ── 文件选择 ────────────────────────────────────────

	_bindPickers() {

		for ( const btn of document.querySelectorAll( '[data-pick]' ) ) {

			btn.addEventListener( 'click', () => $( btn.dataset.pick ).click() );

		}

		$( 'modelDir' ).addEventListener( 'change', ( e ) => {

			if ( e.target.files && e.target.files.length ) this._loadModelFiles( e.target.files );

		} );

		$( 'motionFiles' ).addEventListener( 'change', ( e ) => {

			const files = Array.from( e.target.files || [] );
			if ( ! files.length ) return;

			this.stage.loadMotion( files.map( ( f ) => URL.createObjectURL( f ) ) )
				.catch( ( err ) => this._fail( '动作载入失败', err ) );

		} );

		$( 'cameraFile' ).addEventListener( 'change', ( e ) => {

			const f = ( e.target.files || [] )[ 0 ];
			if ( ! f ) return;

			this.stage.loadCameraVmd( URL.createObjectURL( f ) )
				.catch( ( err ) => this._fail( '相机动作载入失败', err ) );

		} );

		$( 'audioFile' ).addEventListener( 'change', ( e ) => {

			const f = ( e.target.files || [] )[ 0 ];
			if ( ! f ) return;

			this.stage.loadAudio( URL.createObjectURL( f ) );
			this.stage.seek( this.stage.time );
			this.refresh();

		} );

		$( 'audioOffset' ).addEventListener( 'input', ( e ) => {

			const v = Number( e.target.value ) / 10;
			$( 'audioOffsetLabel' ).textContent = v.toFixed( 1 ) + 's';
			this.stage.setAudioOffset( v );

		} );

		$( 'loadUrl' ).addEventListener( 'click', () => {

			const url = $( 'modelUrl' ).value.trim();
			if ( ! url ) return;

			this.stage.loadModel( url )
				.then( () => this.refresh() )
				.catch( ( err ) => this._fail( '模型载入失败', err ) );

		} );

		$( 'modelUrl' ).addEventListener( 'keydown', ( e ) => {

			if ( e.key === 'Enter' ) $( 'loadUrl' ).click();

		} );

	}

	async _loadModelFiles( fileList ) {

		try {

			await this.stage.loadModelFromFiles( fileList );
			this.refresh();

		} catch ( err ) {

			this._fail( '模型载入失败', err );

		}

	}

	_fail( msg, err ) {

		console.error( msg, err );
		$( 'hudMsg' ).textContent = msg + '：' + ( err && err.message ? err.message : err );

	}

	// ── 拖放 ────────────────────────────────────────────

	_bindDrop() {

		const stageEl = $( 'stage' );

		let depth = 0;

		const onOver = ( e ) => {

			e.preventDefault();
			stageEl.classList.add( 'dragover' );

		};

		window.addEventListener( 'dragenter', ( e ) => { e.preventDefault(); depth ++; onOver( e ); } );
		window.addEventListener( 'dragover', ( e ) => { e.preventDefault(); onOver( e ); } );

		window.addEventListener( 'dragleave', ( e ) => {

			e.preventDefault();
			depth = Math.max( 0, depth - 1 );
			if ( depth === 0 ) stageEl.classList.remove( 'dragover' );

		} );

		window.addEventListener( 'drop', async ( e ) => {

			e.preventDefault();
			depth = 0;
			stageEl.classList.remove( 'dragover' );

			const items = e.dataTransfer.items;
			let files = [];

			if ( items && items.length && items[ 0 ].webkitGetAsEntry ) {

				const entries = [];
				for ( const it of items ) {

					const entry = it.webkitGetAsEntry();
					if ( entry ) entries.push( entry );

				}

				files = ( await Promise.all( entries.map( ( en ) => readAll( en ) ) ) ).flat();

			} else {

				files = Array.from( e.dataTransfer.files || [] );

			}

			if ( ! files.length ) return;

			this._route( files );

		} );

	}

	/** 拖进来的东西可能是模型文件夹、VMD、音频，按内容分流 */
	async _route( files ) {

		const models = files.filter( ( f ) => RE_MODEL.test( f.name ) );
		const vmds = files.filter( ( f ) => RE_VMD.test( f.name ) );
		const audios = files.filter( ( f ) => RE_AUDIO.test( f.name ) );

		const model = models[ 0 ] || null;

		if ( model ) {

			// 把同一批文件补上 webkitRelativePath，让贴图能对上
			this._loadModelFiles( files );

			await new Promise( ( r ) => setTimeout( r, 400 ) );

			const motions = vmds.filter( ( f ) => f !== model && ! this._isCameraVmd( f ) );

			if ( motions.length ) {

				this.stage.loadMotion( motions.map( ( f ) => URL.createObjectURL( f ) ) )
					.catch( ( err ) => this._fail( '动作载入失败', err ) );

			}

		} else if ( vmds.length === 1 ) {

			this.stage.loadCameraVmd( URL.createObjectURL( vmds[ 0 ] ) )
				.catch( ( err ) => this._fail( 'VMD 载入失败', err ) );

		} else if ( vmds.length > 1 ) {

			this.stage.loadMotion( vmds.slice( 0, 2 ).map( ( f ) => URL.createObjectURL( f ) ) )
				.catch( ( err ) => this._fail( '动作载入失败', err ) );

		}

		if ( audios.length ) {

			this.stage.loadAudio( URL.createObjectURL( audios[ 0 ] ) );

		}

		this.refresh();

	}

	_isCameraVmd( f ) {

		return /camera|カメラ|镜头/i.test( f.name );

	}

	// ── 渲染开关 ────────────────────────────────────────

	_bindRender() {

		const v = this.viewer;
		const s = this.stage;

		$( 'optOutline' ).addEventListener( 'change', ( e ) => v.setOutline( e.target.checked ) );
		$( 'optShadow' ).addEventListener( 'change', ( e ) => v.setShadow( e.target.checked ) );
		$( 'optGrid' ).addEventListener( 'change', ( e ) => v.setGrid( e.target.checked ) );

		$( 'optLight' ).addEventListener( 'input', ( e ) => v.setLight( e.target.value / 100 ) );
		$( 'optBg' ).addEventListener( 'input', ( e ) => v.setBackground( parseInt( e.target.value.slice( 1 ), 16 ) ) );

		$( 'optBones' ).addEventListener( 'change', ( e ) => s.setBonesVisible( e.target.checked ) );

		$( 'optPhysics' ).addEventListener( 'change', ( e ) => s.setPhysics( e.target.checked ) );
		$( 'optIK' ).addEventListener( 'change', ( e ) => s.setIK( e.target.checked ) );
		$( 'optGrant' ).addEventListener( 'change', ( e ) => s.setGrant( e.target.checked ) );

		$( 'optCameraAnim' ).addEventListener( 'change', ( e ) => {
			if ( ! s.cameraClip ) { $( 'optCameraAnim' ).checked = false; return; }
			s.setCameraAnim( e.target.checked );
		} );

		$( 'btnShot' ).addEventListener( 'click', () => v.screenshot( 'mmd_' + Date.now() + '.png' ) );

		if ( ! s.physicsAvailable ) {

			$( 'optPhysics' ).checked = false;
			$( 'optPhysics' ).disabled = true;
			$( 'optPhysics' ).nextElementSibling.textContent = '物理（Ammo 未就绪）';

		}

	}

	// ── 时间轴 ──────────────────────────────────────────

	_bindTimeline() {

		const s = this.stage;

		$( 'btnPlay' ).addEventListener( 'click', () => s.toggle() );
		$( 'btnStop' ).addEventListener( 'click', () => s.stop() );

		$( 'optLoop' ).addEventListener( 'change', ( e ) => s.setLoop( e.target.checked ) );

		$( 'speedSelect' ).addEventListener( 'change', ( e ) => s.setSpeed( parseFloat( e.target.value ) ) );

		const seek = $( 'seek' );

		seek.addEventListener( 'input', () => {

			const ratio = seek.value / 10000;
			s.seek( ratio * s.duration );
			this._seekLock = performance.now();

		} );

	}

	// ── 表情 ────────────────────────────────────────────

	_bindMorph() {

		const s = this.stage;

		$( 'morphSelect' ).addEventListener( 'change', () => {

			const idx = parseInt( $( 'morphSelect' ).value, 10 );
			const w = $( 'morphWeight' ).value / 100;
			s.setMorph( idx, idx >= 0 ? w : 0 );

		} );

		$( 'morphWeight' ).addEventListener( 'input', () => {

			const idx = parseInt( $( 'morphSelect' ).value, 10 );
			s.setMorph( idx, $( 'morphWeight' ).value / 100 );

		} );

		$( 'morphReset' ).addEventListener( 'click', () => {

			s.resetMorphs();
			$( 'morphWeight' ).value = 0;

		} );

	}

	// ── 快捷键 ──────────────────────────────────────────

	_bindKeyboard() {

		window.addEventListener( 'keydown', ( e ) => {

			if ( /^(INPUT|SELECT|TEXTAREA)$/.test( e.target.tagName ) ) return;

			const s = this.stage;

			if ( e.code === 'Space' ) { e.preventDefault(); s.toggle(); }
			else if ( e.code === 'ArrowLeft' ) { e.preventDefault(); s.seek( s.time - 1 ); }
			else if ( e.code === 'ArrowRight' ) { e.preventDefault(); s.seek( s.time + 1 ); }
			else if ( e.key === 'r' || e.key === 'R' ) s.frameModel();

		} );

	}

	_bindChrome() {

		$( 'panelFold' ).addEventListener( 'click', () => document.getElementById( 'app' ).classList.add( 'folded' ) );
		$( 'panelUnfold' ).addEventListener( 'click', () => document.getElementById( 'app' ).classList.remove( 'folded' ) );

		if ( window.matchMedia( '(max-width: 720px)' ).matches ) {

			document.getElementById( 'app' ).classList.add( 'folded' );

		}

	}

	// ── 刷新 ────────────────────────────────────────────

	refresh() {

		const s = this.stage;

		$( 'btnPlay' ).textContent = s.playing ? '❚❚' : '▶';

		const dur = Math.max( 0.0001, s.duration );
		$( 'timeLabel' ).textContent = fmtTime( s.time ) + ' / ' + fmtTime( s.duration );

		if ( performance.now() - this._seekLock > 260 ) {

			$( 'seek' ).value = String( Math.round( Math.min( 1, s.time / dur ) * 10000 ) );

		}

		if ( s.status && s.status !== this._lastStatus ) {

			this._lastStatus = s.status;
			$( 'hudMsg' ).textContent = s.status;

		}

		// 表情下拉 / 统计：只在模型或时长变化时重建
		const sig = ( s.mesh ? s.mesh.id : - 1 ) + '|' + s.morphs.length + '|' + Math.round( s.duration * 10 );

		if ( sig !== this._morphKey ) {

			this._morphKey = sig;

			const sel = $( 'morphSelect' );
			const prev = sel.value;
			sel.innerHTML = '';

			if ( ! s.morphs.length ) {

				const o = document.createElement( 'option' );
				o.value = '-1';
				o.textContent = '— 没有表情数据 —';
				sel.appendChild( o );

			} else {

				for ( let i = 0; i < s.morphs.length; i ++ ) {

					const o = document.createElement( 'option' );
					o.value = String( i );
					o.textContent = s.morphs[ i ];
					sel.appendChild( o );

				}

			}

			if ( prev && sel.querySelector( 'option[value="' + prev + '"]' ) ) sel.value = prev;

			this._updateStats();

		}

		$( 'hudFps' ).textContent = this.viewer.fps + ' FPS';

	}

	_updateStats() {

		const s = this.stage.stats();

		$( 'statModel' ).textContent = s.name;
		$( 'statVerts' ).textContent = String( s.verts );
		$( 'statMats' ).textContent = String( s.materials );
		$( 'statBones' ).textContent = String( s.bones );
		$( 'statMorphs' ).textContent = String( s.morphs );
		$( 'statSdef' ).textContent = String( s.sdef );
		$( 'statDur' ).textContent = this.stage.duration > 0 ? fmtTime( this.stage.duration ) : '—';

	}

}

/** 递归读取 DataTransferItem 目录 */
function readAll( entry ) {

	return new Promise( ( resolve ) => {

		if ( entry.isFile ) {

			entry.file( ( f ) => resolve( [ f ] ), () => resolve( [] ) );
			return;

		}

		if ( ! entry.isDirectory ) { resolve( [] ); return; }

		const reader = entry.createReader();
		const out = [];

		const next = () => {

			reader.readEntries( async ( entries ) => {

				if ( ! entries.length ) { resolve( out ); return; }

				for ( const en of entries ) {

					const got = await readAll( en );
					// 补上相对路径，贴图才能和模型对上
					for ( const f of got ) {

						if ( ! f.webkitRelativePath || ! f.webkitRelativePath.length ) {

							try {

								Object.defineProperty( f, 'webkitRelativePath', {
									value: ( entry.fullPath || ( '/' + entry.name ) ).replace( /^\//, '' ),
									configurable: true
								} );

							} catch ( e ) { /* 只读就算了 */ }

						}

						out.push( f );

					}

				}

				next();

			}, () => resolve( out ) );

		};

		next();

	} );

}
