/** What the graphics chip draws with. Heights are kilometres; distance fades into the colour of the air. */
const AIR = 'vec3 mist(vec3 c,float d){float a=1.-exp(-d*d/(far*far));return mix(c,airC,a*.96);}';
type Attributes = readonly (readonly [string, number])[];
export type ShaderName = 'ground' | 'flat' | 'sheet' | 'cloud' | 'sky';
export const SHADERS: Readonly<
  Record<ShaderName, readonly [vertex: string, fragment: string, attributes: Attributes]>
> = {
  /** Land: its picture, the sun of the hour with shadows, lines at the heights that matter, air held down under a lid. */
  ground: [
    'attribute vec3 p;attribute vec2 u;uniform mat4 m;varying vec2 v;varying vec3 w;void main(){gl_Position=m*vec4(p,1.);v=u;w=p;}',
    `varying vec2 v;varying vec3 w;uniform sampler2D base,light,field;uniform vec3 eye,sunC,skyC,airC;uniform vec3 on;uniform vec2 lid,roof;uniform float far,ex,wet;${AIR}
vec3 ring(vec3 c,float h,float at,vec3 col,float k){float f=fwidth(h)+1e-5,d=abs(h-at);k*=1.-smoothstep(.07,.2,f);c=mix(c,vec3(1.),(1.-smoothstep(f*1.7,f*3.,d))*k*.7);return mix(c,col,(1.-smoothstep(f*.8,f*1.7,d))*k);}
void main(){vec3 l=texture2D(light,v).rgb;float h=w.y/ex;vec3 c=texture2D(base,v).rgb*(.66+.42*l.g)*(skyC+sunC*l.r*mix(roof.y,1.,smoothstep(roof.x,roof.x+.12,h)));c=mix(c,c*vec3(.8,.86,.92),wet);vec3 f=texture2D(field,v).rgb*5.;
c=ring(c,h,f.b,vec3(.12,.38,.66),on.z);c=ring(c,h,f.g,vec3(.32,.4,.5),on.y);c=ring(c,h,f.r,vec3(.9,.35,.12),on.x);
c=mix(c,vec3(.66,.71,.78),smoothstep(.0,.5,lid.x-h)*lid.y*.5);gl_FragColor=vec4(mist(c,length(w-eye)),1.);}`,
    [
      ['p', 3],
      ['u', 2]
    ]
  ],
  /** Arrows, walls, lines: a colour at every corner. */
  flat: [
    'attribute vec3 p;attribute vec4 q;uniform mat4 m;varying vec4 c;varying vec3 w;void main(){gl_Position=m*vec4(p,1.);c=q;w=p;}',
    `varying vec4 c;varying vec3 w;uniform vec3 eye,airC;uniform float far;${AIR}void main(){gl_FragColor=vec4(mist(c.rgb,length(w-eye)*.6),c.a);}`,
    [
      ['p', 3],
      ['q', 4]
    ]
  ],
  /** Fog and closed cloud, lying across the valleys and thinning out against the slopes. */
  sheet: [
    'attribute vec3 p;uniform mat4 m;varying vec3 w;void main(){gl_Position=m*vec4(p,1.);w=p;}',
    `varying vec3 w;uniform sampler2D land;uniform vec3 eye,airC,col;uniform float far,ex,half_,alpha,drift,rough;${AIR}
float r2(vec2 p){return fract(sin(dot(p,vec2(12.99,78.23)))*43758.5);}float n2(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(r2(i),r2(i+vec2(1,0)),f.x),mix(r2(i+vec2(0,1)),r2(i+vec2(1,1)),f.x),f.y);}
void main(){vec2 u=w.xz/half_*.5+.5;float in_=step(0.,min(min(u.x,u.y),min(1.-u.x,1.-u.y))),g=mix(.7,texture2D(land,clamp(u,0.,1.)).r*5.,in_),h=w.y/ex;float b=n2(w.xz*1.1+drift)*.5+n2(w.xz*2.7-drift)*.3+n2(w.xz*6.1)*.2;float a=alpha*smoothstep(-.02,.16+.1*b,h-g)*mix(1.,smoothstep(.25,.62,b),rough);
gl_FragColor=vec4(mist(col*(.86+.2*b),length(w-eye)),a);}`,
    [['p', 3]]
  ],
  cloud: [
    'attribute vec3 p;attribute vec3 u;uniform mat4 m;varying vec3 v;varying vec3 w;void main(){gl_Position=m*vec4(p,1.);v=u;w=p;}',
    `varying vec3 v,w;uniform sampler2D pic;uniform vec3 eye,airC,tone;uniform float far;${AIR}void main(){vec4 c=texture2D(pic,v.xy);if(c.a<.02)discard;gl_FragColor=vec4(mist(c.rgb/max(c.a,.01)*tone,length(w-eye)),c.a*v.z);}`,
    [
      ['p', 3],
      ['u', 3]
    ]
  ],
  sky: [
    'attribute vec2 p;varying vec2 v;void main(){gl_Position=vec4(p,.9999,1.);v=p;}',
    'varying vec2 v;uniform vec3 rx,ry,rz,sun,low,high,glow;uniform vec2 lens;void main(){vec3 d=normalize(rx*v.x*lens.x+ry*v.y*lens.y-rz);vec3 c=mix(low,high,smoothstep(-.02,.5,d.y));float s=max(dot(d,sun),0.);c+=glow*(pow(s,900.)*1.2+pow(s,24.)*.28);gl_FragColor=vec4(c,1.);}',
    [['p', 2]]
  ]
};
