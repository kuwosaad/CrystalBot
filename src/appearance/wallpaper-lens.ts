import { darkGlassRange, lightGlassRange } from "./wallpaper-palette";

// One GPU context serves the timeline, sticky composer and editor. Each destination
// takes ownership of a finished bitmap, so no pixels travel through JS on scroll.
const vertex = `#version 300 es
uniform vec4 box;
uniform vec2 screen;
out vec2 pos;
void main() {
  vec2 corner = vec2(gl_VertexID & 1,gl_VertexID >> 1);
  pos = box.xy + corner*box.zw;
  gl_Position = vec4((pos/screen*2.-1.) * vec2(1.,-1.),0.,1.);
}`;

const fragment = `#version 300 es
precision highp float;
uniform sampler2D photo;
uniform vec2 cover, light, origin;
uniform vec4 shade;
uniform bool clearGlass;
uniform float photoHeight, stops[5];
uniform vec4 box;
uniform float radius, strength;
uniform vec3 effects; // blur, edge highlights, saturation
in vec2 pos;
out vec4 colour;

vec3 environment(vec2 p, float lod) {
  vec2 uv = (p + origin) / cover;
  return textureLod(photo, uv, lod).rgb;
}
float dim(float y) {
  if(y < .24) return mix(stops[0], stops[1], y / .24);
  if(y < .44) return mix(stops[1], stops[2], (y - .24) / .20);
  if(y < .89) return mix(stops[2], stops[3], (y - .44) / .45);
  return mix(stops[3], stops[4], (y - .89) / .11);
}
float bell(float x) {return exp(-x*x);}

void main() {
  vec2 halfSize = box.zw * .5;
  vec2 local = pos - box.xy - halfSize;
  vec2 q = abs(local) - (halfSize - radius);
  vec2 corner = max(q,0.);
  float len = length(corner);
  // Positive distance inside the rounded rectangle, in CSS pixels.
  float d = radius - len - min(max(q.x,q.y),0.);
  float coverage = smoothstep(-.5*fwidth(d),.5*fwidth(d),d);
  if(coverage == 0.) discard;
  vec2 n = sign(local) * (len > .001 ? corner / len :
    (q.x > q.y ? vec2(1.,0.) : vec2(0.,1.)));
  float width = min(radius*.83, 19. + 6.*strength);
  // Rounded shoulder. Refract the view ray from air into glass (n=1.5).
  float s = clamp(1. - d / width, 0., 1.);
  float sinI = s*s*(1.8-.8*s);
  float cosI = sqrt(1. - sinI*sinI);
  float sinT = sinI / 1.5;
  float cosT = sqrt(1. - sinT*sinT);
  float bend = (sinI*cosT - cosI*sinT) / (cosI*cosT + sinI*sinT);
  vec2 ray = pos - clamp(local*.055,vec2(-22.),vec2(22.)) - n * bend * (52. + strength*21.);
  // Mip levels are built once. Retain detail in the bent strip.
  float lod = effects.x * mix(1.78, .18, smoothstep(.01,.64,s));
  vec3 rgb = environment(ray,lod);
  float rim = 0.;
  if(d < width) {
    float split = .93 * sinI;
    rgb.r = environment(ray + n*split, lod).r;
    rgb.b = environment(ray - n*split, lod).b;
    // A second, inverted reflection picks up bright scenery outside the lens.
    vec3 reflected = environment(pos+n*(12.+127.*sinI), .65);
    float glint = pow(abs(dot(n,light)), 5.);
    float streak = pow(abs(dot(n,normalize(vec2(-.24,.97)))), 16.);
    float grazing = .5 + .5*cos(dot(local,vec2(.026,.038)) + dot(light,vec2(2.,4.)));
    float band = bell((d-3.6)/2.8);
    rgb = mix(rgb, reflected*2.13, effects.y*.48*band);
    rgb *= 1. + .34*s - .48*bell((d-6.)/2.8);
    rim = (.12 + .85*glint + .34*streak*grazing)*bell((d-1.)/.76)
        + (.048 + .13*glint)*band + .10*glint*bell((d-7.)/5.);
  }
  vec3 body = mix(rgb,shade.rgb/255.,dim((pos.y+origin.y)/photoHeight));
  float lum = dot(body,vec3(.2126,.7152,.0722));
  body = mix(vec3(lum),body,1. + .13*effects.z);
  if(!clearGlass) body += vec3(.059,.068,.076) * (.82 - .23*local.y/halfSize.y + .23*strength);
  body = clamp(body + vec3(.94,.975,1.)*rim*effects.y,0.,1.);
  // Bound highlights without crushing dark detail. A fixed white mix keeps
  // different shadow values distinct under dark ink, even on a grey photo.
  float peak = max(max(body.r,body.g),body.b);
  float gain = ${darkGlassRange} / (${darkGlassRange} + (1. - ${darkGlassRange}) * peak);
  vec3 readable = shade.a > .5 ? body * gain
                                : mix(vec3(1.),body,${lightGlassRange});
  if(!clearGlass) body = mix(body,readable,smoothstep(1.,2.,d));
  colour = vec4(body,1.) * coverage;
}`;

export type Lens = { rect: DOMRect; radius: number; strength: number; opacity: number };
type LensFrame = {
  layer: DOMRect;
  clip: DOMRect;
  photo: DOMRect;
  optics: number[];
  clear?: boolean;
  boxes: Lens[];
  scale: number;
  angle: number;
  effects: [number, number, number];
};

export function lensResolution(width: number, height: number, density: number, touch: boolean, slow: boolean) {
  const budget = touch ? 1_850_000 : 6_000_000;
  return Math.min(density, touch && slow ? 1.25 : 2, Math.sqrt(budget / (width * height)));
}

function createRenderer(buffer: OffscreenCanvas) {
  const gl = buffer.getContext("webgl2", { alpha: true, antialias: false, depth: false });
  if (!gl) throw Error("WebGL unavailable");
  const program = gl.createProgram()!;
  const compile = (kind: number, source: string) => {
    const shader = gl.createShader(kind)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  };
  compile(gl.VERTEX_SHADER, vertex);
  compile(gl.FRAGMENT_SHADER, fragment);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error("Lens shader unavailable");
  gl.useProgram(program);
  // Source RGBA fades with the column. Only geometric coverage masks the
  // destination, so a nested card replaces its already-faded parent once.
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const effectsLocation = uniform("effects");
  const screen = uniform("screen"), cover = uniform("cover"), light = uniform("light");
  const box = uniform("box"), radius = uniform("radius"), strength = uniform("strength");
  const clearGlass = uniform("clearGlass");
  const origin = uniform("origin"), shade = uniform("shade"), stops = uniform("stops[0]"), photoHeight = uniform("photoHeight");
  const tex = gl.TEXTURE_2D;
  const clients = new Set<{ suspend: () => void; restore: () => void }>();
  let lost = false;
  buffer.addEventListener("webglcontextlost", event => {
    event.preventDefault();
    lost = true;
    for (const client of clients) client.suspend();
  }, { once: true });
  buffer.addEventListener("webglcontextrestored", () => {
    // Programs, uniform locations and textures all belonged to the lost context.
    shared = undefined;
    for (const client of [...clients]) client.restore();
  }, { once: true });

  return {
    load(image: HTMLImageElement, suspend: () => void, restore: () => void) {
      const texture = gl.createTexture();
      if (!texture) throw Error("Lens texture unavailable");
      gl.bindTexture(tex, texture);
      gl.texImage2D(tex, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.texParameteri(tex, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(tex, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(tex, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.generateMipmap(tex);
      if (gl.getError() !== gl.NO_ERROR) {
        gl.deleteTexture(texture);
        throw Error("Could not load wallpaper");
      }
      const client = { suspend, restore };
      clients.add(client);
      return {
        dispose() {
          clients.delete(client);
          // Handles from the lost context are invalid even after restoration.
          if (lost || gl.isContextLost()) return;
          gl.deleteTexture(texture);
          if (!clients.size) buffer.width = buffer.height = 1;
        },
        draw({ layer, clip, photo, optics, clear, boxes, scale, angle, effects }: LensFrame) {
          const width = Math.max(1, Math.floor(layer.width * scale));
          const height = Math.max(1, Math.floor(layer.height * scale));
          if (width !== buffer.width) buffer.width = width;
          if (height !== buffer.height) buffer.height = height;
          gl.viewport(0, 0, width, height);
          gl.bindTexture(tex, texture);
          const zoom = Math.max(photo.width / image.naturalWidth, photo.height / image.naturalHeight);
          const artWidth = image.naturalWidth * zoom;
          gl.uniform2f(screen, layer.width, layer.height);
          gl.uniform2f(cover, artWidth, image.naturalHeight * zoom);
          gl.uniform2f(origin, layer.left - photo.left + (artWidth - photo.width) / 2, layer.top - photo.top);
          gl.uniform1f(photoHeight, photo.height);
          gl.uniform1i(clearGlass, clear ? 1 : 0);
          gl.uniform4fv(shade, optics.slice(0, 4));
          gl.uniform1fv(stops, optics.slice(4));
          gl.uniform3fv(effectsLocation, effects);
          gl.uniform2f(light, Math.cos(angle), Math.sin(angle));
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.enable(gl.SCISSOR_TEST);
          gl.scissor(Math.round((clip.left - layer.left) * scale), Math.round((layer.bottom - clip.bottom) * scale),
            Math.round(clip.width * scale), Math.round(clip.height * scale));
          for (const lens of boxes) {
            const { left, top, width, height } = lens.rect;
            gl.uniform4f(box, left - layer.left, top - layer.top, width, height);
            gl.uniform1f(radius, Math.min(lens.radius, width / 2, height / 2));
            gl.uniform1f(strength, lens.strength);
            gl.blendColor(0, 0, 0, lens.opacity);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          }
          gl.disable(gl.SCISSOR_TEST);
          return buffer.transferToImageBitmap();
        },
      };
    },
  };
}

let shared: ReturnType<typeof createRenderer> | undefined;
let buffer: OffscreenCanvas | undefined;
export function loadLens(image: HTMLImageElement, suspend: () => void, restore: () => void) {
  buffer ??= new OffscreenCanvas(1, 1);
  shared ??= createRenderer(buffer);
  return shared.load(image, suspend, restore);
}
