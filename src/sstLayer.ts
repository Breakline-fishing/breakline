// The temperature colour layer, drawn by the graphics chip: each screen pixel interpolates the four
// nearest values (bilinear) and then looks up its colour, so it stays smooth at every zoom.
import type * as maplibregl from 'maplibre-gl';
import type { Grid as SstGrid } from './sst';

/** Where the values sit; the values themselves come separately. */
type Grid = Pick<SstGrid, 'width' | 'height' | 'west' | 'north' | 'step'>;

export const PALETTE = ['#2554c7', '#2b8cbe', '#41b6a6', '#73c76b', '#c5dc5a', '#fde15a', '#fdae42', '#f4702f', '#d7301f', '#a50f26'];

/** For helm mode: the screen is tinted red on top, so only dark-to-light matters here. */
export const NIGHT_PALETTE = ['#2e2e2e', '#363636', '#3f3f3f', '#494949', '#545454', '#606060', '#6d6d6d', '#7b7b7b', '#898989', '#989898'];

const VERTEX = `#version 300 es
uniform mat4 u_matrix;
in vec2 a_pos;
out vec2 v_pos;
void main() { v_pos = a_pos; gl_Position = u_matrix * vec4(a_pos, 0.0, 1.0); }`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D u_temps;
uniform sampler2D u_ramp;
uniform vec3 u_origin; // west, north, step
uniform vec2 u_range;
uniform float u_opacity;
in vec2 v_pos;
out vec4 color;
const float PI = 3.141592653589793;
void main() {
  float lon = v_pos.x * 360.0 - 180.0;
  float lat = degrees(atan(sinh(PI * (1.0 - 2.0 * v_pos.y))));
  vec2 p = vec2(lon - u_origin.x, u_origin.y - lat) / u_origin.z;
  ivec2 size = textureSize(u_temps, 0);
  ivec2 base = ivec2(floor(p));
  vec2 f = p - vec2(base);
  float sum = 0.0, weight = 0.0;
  for (int j = 0; j < 2; j++)
    for (int i = 0; i < 2; i++) {
      float t = texelFetch(u_temps, clamp(base + ivec2(i, j), ivec2(0), size - 1), 0).r;
      float w = (i == 0 ? 1.0 - f.x : f.x) * (j == 0 ? 1.0 - f.y : f.y);
      if (t > -100.0) { sum += t * w; weight += w; }
    }
  if (weight < 0.001) discard;
  float at = clamp((sum / weight - u_range.x) / (u_range.y - u_range.x), 0.0, 1.0);
  vec3 rgb = texture(u_ramp, vec2((at * 255.0 + 0.5) / 256.0, 0.5)).rgb;
  color = vec4(rgb, 1.0) * u_opacity;
}`;

const mercX = (lon: number) => (lon + 180) / 360;
const mercY = (lat: number) => (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2;

export class SstLayer implements maplibregl.CustomLayerInterface {
  readonly type = 'custom';
  constructor(readonly id = 'sst') {}
  private map?: maplibregl.Map;
  private gl?: WebGL2RenderingContext;
  private program?: WebGLProgram;
  private buffer?: WebGLBuffer;
  private temps?: WebGLTexture;
  private ramp?: WebGLTexture;
  private pending?: { grid: Grid; temps: Float32Array };
  private grid?: Grid;
  private range: [number, number] = [14, 22];
  private opacity = 1;
  private palette = PALETTE;
  private rampChanged = true;

  setPalette(palette: string[]) {
    this.palette = palette;
    this.rampChanged = true;
    this.map?.triggerRepaint();
  }

  setData(grid: Grid, temps: Float32Array) {
    this.pending = { grid, temps };
    this.map?.triggerRepaint();
  }
  setRange(range: [number, number]) {
    this.range = range;
    this.map?.triggerRepaint();
  }
  setOpacity(opacity: number) {
    this.opacity = opacity;
    this.map?.triggerRepaint();
  }

  onAdd(map: maplibregl.Map, context: WebGLRenderingContext | WebGL2RenderingContext) {
    const gl = context as WebGL2RenderingContext;
    this.map = map;
    this.gl = gl;
    const program = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'shader');
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    this.program = program;
    this.buffer = gl.createBuffer()!;

    this.ramp = gl.createTexture()!;
    this.rampChanged = true;
  }

  /** A 256-step colour strip from the palette. */
  private uploadRamp(gl: WebGL2RenderingContext) {
    this.rampChanged = false;
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 1;
    const ctx = canvas.getContext('2d')!;
    const gradient = ctx.createLinearGradient(0, 0, 256, 0);
    this.palette.forEach((c, i) => gradient.addColorStop(i / (this.palette.length - 1), c));
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 256, 1);
    gl.bindTexture(gl.TEXTURE_2D, this.ramp!);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.LINEAR);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
  }

  private upload(gl: WebGL2RenderingContext) {
    const { grid, temps } = this.pending!;
    this.pending = undefined;
    this.grid = grid;
    this.temps ??= gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.temps);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    const data = temps.map((t) => (Number.isNaN(t) ? -999 : t));
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, grid.width, grid.height, 0, gl.RED, gl.FLOAT, data);
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);

    const half = grid.step / 2;
    const x0 = mercX(grid.west - half);
    const x1 = mercX(grid.west + (grid.width - 0.5) * grid.step);
    const y0 = mercY(grid.north + half);
    const y1 = mercY(grid.north - (grid.height - 0.5) * grid.step);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer!);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([x0, y0, x1, y0, x0, y1, x1, y1]), gl.STATIC_DRAW);
  }

  render(context: WebGLRenderingContext | WebGL2RenderingContext, args: maplibregl.CustomRenderMethodInput) {
    const gl = context as WebGL2RenderingContext;
    if (this.pending) this.upload(gl);
    if (this.rampChanged) this.uploadRamp(gl);
    const program = this.program!;
    if (!this.grid) return;
    const at = (name: string) => gl.getUniformLocation(program, name);
    gl.useProgram(program);
    gl.uniformMatrix4fv(at('u_matrix'), false, args.defaultProjectionData.mainMatrix);
    gl.uniform3f(at('u_origin'), this.grid.west, this.grid.north, this.grid.step);
    gl.uniform2f(at('u_range'), this.range[0], this.range[1]);
    gl.uniform1f(at('u_opacity'), this.opacity);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.ramp!);
    gl.uniform1i(at('u_ramp'), 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.temps!);
    gl.uniform1i(at('u_temps'), 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer!);
    const pos = gl.getAttribLocation(program, 'a_pos');
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}
