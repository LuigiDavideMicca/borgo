// Web Vitals from real visitors: the script the render service writes into
// every document when BORGO_VITALS is on, and the settings it is written
// with. The go front takes what it posts at /_vitals (vitals.go) and writes
// it on /metrics as histograms by route pattern and device.
//
// The script measures what web-vitals measures, the same way, without the
// library: TTFB from the navigation entry, FCP from the paint entries, LCP as
// the last largest-contentful-paint entry before the visitor first presses a
// key or a pointer, CLS as the largest session window of layout shifts not
// caused by input (shifts under a second apart, five seconds at most), and
// INP as the 98th percentile of the interactions' longest event, near
// enough: the longest interaction, past every fiftieth. Each one relative to
// the activation of a prerendered page. When the page is first hidden it
// posts them once, to its own origin, with no cookie: a fetch with
// credentials "omit" and keepalive, which outlives the page. It sends the
// path the page was loaded at and the device - mobile where the primary
// pointer is coarse and cannot hover - and nothing else about the visitor.
// A page left out by the sample runs nothing but the coin toss.
export const VITALS_PATH = "/_vitals";

// what the script is written with: the share of page views that report
export type VitalsSetting = { sample: number };

// the script itself, ES2017, under 2 kB. Its text holds no nonce, no "</"
// and no "<!--": a copy a CDN keeps allows it by its hash, and nothing in it
// can end the element or open a comment the go front cannot read past. Read
// with the comment at the top of this file: v is what is measured, a the
// activation of a prerendered page, q whether LCP is final, c/w/f/g the
// largest CLS window and the open one, h/r/k the interactions' longest
// events, the ten longest, and how many there were
export function vitalsScript(sample: number): string {
  return (
    `(function(){if(Math.random()>=${JSON.stringify(sample)})return;` +
    `var P=performance,v={},s=0,p=location.pathname,a=0,d=matchMedia("(hover:none) and (pointer:coarse)").matches?"mobile":"desktop";` +
    `function o(t,f,x){try{var b=new PerformanceObserver(function(l){f(l.getEntries())});x=x||{};x.type=t;x.buffered=!0;b.observe(x);return 1}catch(e){}}` +
    `function m(t){return Math.max(t-a,0)}` +
    `var n=P.getEntriesByType&&P.getEntriesByType("navigation")[0];` +
    `if(n){a=n.activationStart||0;if(n.responseStart>0&&n.responseStart<=P.now())v.TTFB=m(n.responseStart)}` +
    `o("paint",function(l){l.forEach(function(e){if(e.name=="first-contentful-paint"&&v.FCP==null)v.FCP=m(e.startTime)})});` +
    `var q=0;o("largest-contentful-paint",function(l){if(!q&&l.length)v.LCP=m(l[l.length-1].startTime)});` +
    `["keydown","pointerdown"].forEach(function(t){addEventListener(t,function(){q=1},{once:!0,capture:!0})});` +
    `var c=0,w=0,f=0,g=0;v.CLS=0;` +
    `if(!o("layout-shift",function(l){l.forEach(function(e){if(e.hadRecentInput)return;if(w&&e.startTime-g<1e3&&e.startTime-f<5e3)w+=e.value;else{w=e.value;f=e.startTime}g=e.startTime;if(w>c)c=w});v.CLS=c}))delete v.CLS;` +
    `var h={},r=[],k=0;` +
    `function i(l){l.forEach(function(e){var id=e.interactionId;if(!id)return;if(h[id]==null){h[id]=0;k++}if(e.duration<=h[id])return;h[id]=e.duration;r=r.filter(function(x){return x.i!=id});r.push({i:id,d:e.duration});r.sort(function(x,y){return y.d-x.d});r.length=Math.min(r.length,10)});var j=Math.min(r.length-1,Math.floor((P.interactionCount||k)/50));if(j>=0)v.INP=r[j].d}` +
    `o("event",i,{durationThreshold:40});o("first-input",i);` +
    `function z(){if(s)return;s=1;var b={p:p,d:d};for(var y in v)b[y]=y=="CLS"?Math.round(v[y]*1e4)/1e4:Math.round(v[y]);` +
    `try{fetch(${JSON.stringify(VITALS_PATH)},{method:"POST",body:JSON.stringify(b),keepalive:!0,credentials:"omit"}).catch(function(){})}catch(e){}}` +
    `addEventListener("visibilitychange",function(){if(document.visibilityState=="hidden")z()},!0);addEventListener("pagehide",z,!0)})();`
  );
}

// the tag, with the nonce of the document it goes into
export const vitalsTag = (script: string, nonceAttr: string): string => `<script${nonceAttr}>${script}</script>`;
