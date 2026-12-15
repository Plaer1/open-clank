import{B}from"./chunk-jmw0hq46.js";import{e,t,re,x,h,S,p,g,A,m,v,w,b,I,_}from"./chunk-scvyvgbm.js";import"./chunk-3wccgh0t.js";import{D}from"./chunk-55n9jcfd.js";var L={showLegend:!0,ticks:5,max:null,min:0,graticule:"circle"},E=32,F={axes:[],curves:[],options:L},M=structuredClone(F),U=x.radar,X=e(()=>_({...U,...h().radar}),"getConfig"),P=e(()=>M.axes,"getAxes"),K=e(()=>M.curves,"getCurves"),N=e(()=>M.options,"getOptions"),Y=e((n)=>{M.axes=n.map((a)=>({name:a.name,label:a.label??a.name}))},"setAxes"),Z=e((n)=>{M.curves=n.map((a)=>({name:a.name,label:a.label??a.name,entries:q(a.entries)}))},"setCurves"),q=e((n)=>{if(n[0].axis==null)return n.map((r)=>r.value);let a=P();if(a.length===0)throw Error("Axes must be populated before curves for reference entries");return a.map((r)=>{let s=n.find((o)=>o.axis?.$refText===r.name);if(s===void 0)throw Error("Missing entry for axis "+r.label);return s.value})},"computeCurveEntries"),J=e((n)=>{let a=n.reduce((r,s)=>(r[s.name]=s,r),{});if(M.options={showLegend:a.showLegend?.value??L.showLegend,ticks:a.ticks?.value??L.ticks,max:a.max?.value??L.max,min:a.min?.value??L.min,graticule:a.graticule?.value??L.graticule},M.options.ticks>E)t.warn(`Radar diagram ticks (${M.options.ticks}) exceeds maximum allowed (${E}). Using ${E} instead.`),M.options.ticks=E},"setOptions"),Q=e(()=>{p(),M=structuredClone(F)},"clear"),O={getAxes:P,getCurves:K,getOptions:N,setAxes:Y,setCurves:Z,setOptions:J,getConfig:X,clear:Q,setAccTitle:g,getAccTitle:A,setDiagramTitle:w,getDiagramTitle:b,getAccDescription:v,setAccDescription:m},tt=e((n)=>{B(n,O);let{axes:a,curves:r,options:s}=n;O.setAxes(a),O.setCurves(r),O.setOptions(s)},"populate"),et={parse:e(async(n)=>{let a=await D("radar",n);t.debug(a),tt(a)},"parse")},at=e((n,a,r,s)=>{let o=s.db,c=o.getAxes(),d=o.getCurves(),i=o.getOptions(),l=o.getConfig(),u=o.getDiagramTitle(),y=I(a),f=rt(y,l),C=i.max??Math.max(...d.map((R)=>Math.max(...R.entries))),T=i.min,k=Math.min(l.width,l.height)/2;nt(f,c,k,i.ticks,i.graticule),st(f,c,k,l),z(f,c,d,T,C,i.graticule,l),V(f,d,i.showLegend,l),f.append("text").attr("class","radarTitle").text(u).attr("x",0).attr("y",-l.height/2-l.marginTop)},"draw"),rt=e((n,a)=>{let r=a.width+a.marginLeft+a.marginRight,s=a.height+a.marginTop+a.marginBottom,o={x:a.marginLeft+a.width/2,y:a.marginTop+a.height/2};return S(n,s,r,a.useMaxWidth??!0),n.attr("viewBox",`0 0 ${r} ${s}`).attr("overflow","visible"),n.append("g").attr("transform",`translate(${o.x}, ${o.y})`)},"drawFrame"),nt=e((n,a,r,s,o)=>{if(o==="circle")for(let c=0;c<s;c++){let d=r*(c+1)/s;n.append("circle").attr("r",d).attr("class","radarGraticule")}else if(o==="polygon"){let c=a.length;for(let d=0;d<s;d++){let i=r*(d+1)/s,l=a.map((u,y)=>{let f=2*y*Math.PI/c-Math.PI/2,C=i*Math.cos(f),T=i*Math.sin(f);return`${C},${T}`}).join(" ");n.append("polygon").attr("points",l).attr("class","radarGraticule")}}},"drawGraticule"),st=e((n,a,r,s)=>{let o=a.length;for(let c=0;c<o;c++){let d=a[c].label,i=2*c*Math.PI/o-Math.PI/2,l=Math.cos(i),u=Math.sin(i);n.append("line").attr("x1",0).attr("y1",0).attr("x2",r*s.axisScaleFactor*l).attr("y2",r*s.axisScaleFactor*u).attr("class","radarAxisLine");let y=l>0.01?"start":l<-0.01?"end":"middle",f=u>0.01?"hanging":u<-0.01?"auto":"central",C=4;n.append("text").text(d).attr("x",r*s.axisLabelFactor*l+C*l).attr("y",r*s.axisLabelFactor*u+C*u).attr("text-anchor",y).attr("dominant-baseline",f).attr("class","radarAxisLabel")}},"drawAxes");function z(n,a,r,s,o,c,d){let i=a.length,l=Math.min(d.width,d.height)/2;r.forEach((u,y)=>{if(u.entries.length!==i)return;let f=u.entries.map((C,T)=>{let k=2*Math.PI*T/i-Math.PI/2,R=G(C,s,o,l),H=R*Math.cos(k),j=R*Math.sin(k);return{x:H,y:j}});if(c==="circle")n.append("path").attr("d",W(f,d.curveTension)).attr("class",`radarCurve-${y}`);else if(c==="polygon")n.append("polygon").attr("points",f.map((C)=>`${C.x},${C.y}`).join(" ")).attr("class",`radarCurve-${y}`)})}e(z,"drawCurves");function G(n,a,r,s){let o=Math.min(Math.max(n,a),r);return s*(o-a)/(r-a)}e(G,"relativeRadius");function W(n,a){let r=n.length,s=`M${n[0].x},${n[0].y}`;for(let o=0;o<r;o++){let c=n[(o-1+r)%r],d=n[o],i=n[(o+1)%r],l=n[(o+2)%r],u={x:d.x+(i.x-c.x)*a,y:d.y+(i.y-c.y)*a},y={x:i.x-(l.x-d.x)*a,y:i.y-(l.y-d.y)*a};s+=` C${u.x},${u.y} ${y.x},${y.y} ${i.x},${i.y}`}return`${s} Z`}e(W,"closedRoundCurve");function V(n,a,r,s){if(!r)return;let o=(s.width/2+s.marginRight)*3/4,c=-(s.height/2+s.marginTop)*3/4,d=20;a.forEach((i,l)=>{let u=n.append("g").attr("transform",`translate(${o}, ${c+l*d})`);u.append("rect").attr("width",12).attr("height",12).attr("class",`radarLegendBox-${l}`),u.append("text").attr("x",16).attr("y",0).attr("class","radarLegendText").text(i.label)})}e(V,"drawLegend");var ot={draw:at},it=e((n,a)=>{let r="";for(let s=0;s<n.THEME_COLOR_LIMIT;s++){let o=n[`cScale${s}`];r+=`
		.radarCurve-${s} {
			color: ${o};
			fill: ${o};
			fill-opacity: ${a.curveOpacity};
			stroke: ${o};
			stroke-width: ${a.curveStrokeWidth};
		}
		.radarLegendBox-${s} {
			fill: ${o};
			fill-opacity: ${a.curveOpacity};
			stroke: ${o};
		}
		`}return r},"genIndexStyles"),lt=e((n)=>{let a=re(),r=h(),s=_(a,r.themeVariables),o=_(s.radar,n);return{themeVariables:s,radarOptions:o}},"buildRadarStyleOptions"),ct=e(({radar:n}={})=>{let{themeVariables:a,radarOptions:r}=lt(n);return`
	.radarTitle {
		font-size: ${a.fontSize};
		color: ${a.titleColor};
		dominant-baseline: hanging;
		text-anchor: middle;
	}
	.radarAxisLine {
		stroke: ${r.axisColor};
		stroke-width: ${r.axisStrokeWidth};
	}
	.radarAxisLabel {
		font-size: ${r.axisLabelFontSize}px;
		color: ${r.axisColor};
	}
	.radarGraticule {
		fill: ${r.graticuleColor};
		fill-opacity: ${r.graticuleOpacity};
		stroke: ${r.graticuleColor};
		stroke-width: ${r.graticuleStrokeWidth};
	}
	.radarLegendText {
		text-anchor: start;
		font-size: ${r.legendFontSize}px;
		dominant-baseline: hanging;
	}
	${it(a,r)}
	`},"styles"),vt={parser:et,db:O,renderer:ot,styles:ct};export{vt as diagram};
