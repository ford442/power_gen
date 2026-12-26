/**
 * WebGL2 debug controls: wireframe and particle / normal views. Exposed on
 * window.webgl2Debug for Playwright hooks. Pause, step and slow motion are the
 * session clock's (session/session-clock.ts), shared with WebGPU.
 */

export class WebGL2DebugControls {
  constructor() {
    this.wireframe = false;
    this.debugParticles = 0; // 0=off, 1=id/phase, 2=velocity heat
    this.debugNormals = false;
    this.particleScale = 1.0;

    window.webgl2Debug = this;
    this._bindKeys();
  }

  _bindKeys() {
    document.addEventListener('keydown', (e) => {
      if (!window.currentRenderer || window.currentRenderer !== 'webgl2') return;
      const tag = e.target instanceof Element ? e.target.tagName : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      switch (e.key.toLowerCase()) {
        case 'w': this.wireframe = !this.wireframe; console.log('[webgl2] wireframe:', this.wireframe); break;
        case 'p': this.debugParticles = (this.debugParticles + 1) % 3; console.log('[webgl2] particle debug:', this.debugParticles); break;
        case 'n': this.debugNormals = !this.debugNormals; console.log('[webgl2] normal debug:', this.debugNormals); break;
        default: break;
      }
    });
  }

  get debugMode() {
    return this.debugNormals ? 1 : 0;
  }
}
