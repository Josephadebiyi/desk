import { useEffect, useRef } from 'react'
import { useReducedMotion } from 'framer-motion'
import './grain.css'

/**
 * Slow, blurred colour drifting under film grain. Every field on the page shares one small WebGL
 * renderer: it paints a low-resolution frame which is copied into each visible band, and the grain
 * itself is a CSS layer (see grain.css), so it stays crisp on any screen.
 * Without WebGL the band falls back to the CSS gradient behind the canvas.
 */

type Tone = 'night' | 'dusk' | 'lime'
type Rgb = [number, number, number]

const hex = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as Rgb

/** base, body, light, glow: all from the ZionDesk palette in index.css. */
const TONES: Record<Tone, { colors: [Rgb, Rgb, Rgb, Rgb]; glow: number }> = {
  night: { colors: [hex('#120c2b'), hex('#5221e6'), hex('#ab92ff'), hex('#b4e33a')], glow: 1 },
  dusk: { colors: [hex('#120c2b'), hex('#3a1a9e'), hex('#6c34ff'), hex('#9fcb36')], glow: 0.55 },
  lime: { colors: [hex('#b4e33a'), hex('#c4ec62'), hex('#e6f8b6'), hex('#ab92ff')], glow: 0.6 },
}

const VERT = 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}'
const FRAG = `
precision highp float;
uniform vec2 r; uniform float t; uniform float seed; uniform float g; uniform vec3 c[4];
float blob(vec2 p, vec2 o, vec2 s, float a){
  p -= o; float k = cos(a), q = sin(a); p = mat2(k, -q, q, k) * p / s;
  return exp(-dot(p, p));
}
void main(){
  vec2 uv = gl_FragCoord.xy / r;
  vec2 p = uv;
  p.x += .07 * sin(p.y * 4.2 + t * .31 + seed) + .03 * sin(p.y * 9. - t * .2);
  p.y += .08 * sin(p.x * 3.6 - t * .27 + seed * 1.7);
  float s = sin(t * .17 + seed), k = cos(t * .13 + seed);
  vec3 col = c[0];
  col = mix(col, c[1], .95 * blob(p, vec2(.12 + .05 * s, .78), vec2(.42, .5), .5));
  col = mix(col, c[1], .80 * blob(p, vec2(.78, .30 + .06 * k), vec2(.40, .34), -.6));
  col = mix(col, c[2], .62 * blob(p, vec2(.02, .40 + .05 * k), vec2(.20, .42), .35));
  col = mix(col, c[2], .40 * blob(p, vec2(.66 + .04 * s, .06), vec2(.30, .16), .2));
  float glow = blob(p, vec2(.97 + .03 * k, .80 + .04 * s), vec2(.17, .42), -.55);
  col = mix(col, c[0], .75 * g * blob(p, vec2(.80, .78), vec2(.20, .55), -.55));
  col = mix(col, c[3], .95 * g * glow);
  gl_FragColor = vec4(col, 1.);
}`

type Field = { ctx: CanvasRenderingContext2D; tone: Tone; seed: number; visible: boolean; drawn: boolean }

const W = 288
const H = 180
const fields = new Set<Field>()
let raf = 0
let last = 0
let still = false
let paint: ((f: Field, time: number) => void) | null | undefined

function createPainter() {
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const gl = canvas.getContext('webgl', { antialias: false, depth: false, preserveDrawingBuffer: true })
  if (!gl) return null
  const program = gl.createProgram()!
  for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, src)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null
  gl.useProgram(program)
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  const at = gl.getAttribLocation(program, 'p')
  gl.enableVertexAttribArray(at)
  gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0)
  const u = (name: string) => gl.getUniformLocation(program, name)
  const loc = { r: u('r'), t: u('t'), seed: u('seed'), g: u('g'), c: u('c[0]') }
  gl.uniform2f(loc.r, W, H)
  return (f: Field, time: number) => {
    if (gl.isContextLost()) return
    const tone = TONES[f.tone]
    gl.uniform1f(loc.t, time)
    gl.uniform1f(loc.seed, f.seed)
    gl.uniform1f(loc.g, tone.glow)
    gl.uniform3fv(loc.c, tone.colors.flat())
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    f.ctx.drawImage(canvas, 0, 0)
    f.drawn = true
  }
}

function loop(now: number) {
  raf = 0
  // The drift is slow, so ~24 frames a second is plenty.
  if (now - last > 40) {
    last = now
    for (const f of fields) if (f.visible && !(still && f.drawn)) paint?.(f, still ? 0 : now / 1000)
  }
  wake()
}

function wake() {
  if (!raf && paint && [...fields].some((f) => f.visible && !(still && f.drawn))) raf = requestAnimationFrame(loop)
}

export default function GrainField({ tone = 'night', seed = 0 }: { tone?: Tone; seed?: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const reduce = useReducedMotion()

  useEffect(() => {
    const el = ref.current
    const ctx = el?.getContext('2d')
    if (!el || !ctx) return
    still = !!reduce
    if (paint === undefined) paint = createPainter()
    if (!paint) return
    const field: Field = { ctx, tone, seed, visible: false, drawn: false }
    fields.add(field)
    const io = new IntersectionObserver(([e]) => {
      field.visible = e.isIntersecting
      wake()
    }, { rootMargin: '120px' })
    io.observe(el)
    return () => {
      io.disconnect()
      fields.delete(field)
    }
  }, [tone, seed, reduce])

  return (
    <div className={`grain-field grain-${tone}`} aria-hidden="true">
      <canvas ref={ref} width={W} height={H} />
    </div>
  )
}
