import{B}from"./chunk-jmw0hq46.js";import{e,t,re,x,h,S,p,g,A,m,v,w,b,I,_}from"./chunk-scvyvgbm.js";import"./chunk-3wccgh0t.js";import{D}from"./chunk-55n9jcfd.js";var ht=e(()=>({domains:new Map,transitions:[]}),"createDefaultData"),ot=ht(),St=e(()=>ot.domains,"getDomains"),Mt=e(()=>ot.transitions,"getTransitions"),zt=e((n)=>{if(!n)return;for(let o of n){let a=o.domain,r=(o.items??[]).map((l)=>({label:l.label}));ot.domains.set(a,{name:a,items:r})}},"setDomains"),Lt=e((n)=>{if(!n)return;ot.transitions=n.filter((o)=>{if(o.from===o.to)return t.warn(`Cynefin: self-loop transition on domain "${o.from}" is not meaningful and will be skipped.`),!1;return!0}).map((o)=>({from:o.from,to:o.to,label:o.label||void 0}))},"setTransitions"),Nt=e(()=>_({...x.cynefin,...h().cynefin}),"getConfig"),Pt=e(()=>{p(),ot=ht()},"clear"),it={getDomains:St,getTransitions:Mt,setDomains:zt,setTransitions:Lt,getConfig:Nt,clear:Pt,setAccTitle:g,getAccTitle:A,setDiagramTitle:w,getDiagramTitle:b,getAccDescription:v,setAccDescription:m},It=e((n)=>{B(n,it),it.setDomains(n.domains),it.setTransitions(n.transitions)},"populate"),Wt={parse:e(async(n)=>{let o=await D("cynefin",n);t.debug(o),It(o)},"parse")};function nt(n){let o=n+1831565813|0;return o=Math.imul(o^o>>>15,o|1),o^=o+Math.imul(o^o>>>7,o|61),((o^o>>>14)>>>0)/4294967296}e(nt,"seededRandom");function xt(n){let o=0;for(let a=0;a<n.length;a++){let r=n.charCodeAt(a);o=(o<<5)-o+r,o|=0}return o}e(xt,"hashString");function $t(n,o){if(typeof n==="number"&&Number.isFinite(n)&&n!==0)return n;return xt(o)}e($t,"resolveSeed");function bt(n,o,a,r){let l=n/2,u=r??n*0.015,at=7,Z=o/7,f=[];for(let i=0;i<=7;i++){let C=nt(a+i*17)*u*2-u;f.push({x:l+C,y:i*Z})}let F=`M${f[0].x},${f[0].y}`;for(let i=0;i<f.length-1;i++){let C=f[i],c=f[i+1],y=(C.y+c.y)/2,P=i%2===0?1:-1,M=u*1.5*P*nt(a+i*31+7),J=C.x+M,K=y,tt=c.x-M;F+=` C${J},${K} ${tt},${y} ${c.x},${c.y}`}return F}e(bt,"generateFoldPath");function wt(n,o,a,r){let l=o/2,u=r??o*0.015,at=7,Z=n/7,f=[];for(let i=0;i<=7;i++){let C=nt(a+i*23)*u*2-u;f.push({x:i*Z,y:l+C})}let F=`M${f[0].x},${f[0].y}`;for(let i=0;i<f.length-1;i++){let C=f[i],c=f[i+1],y=(C.x+c.x)/2,P=i%2===0?1:-1,M=u*1.5*P*nt(a+i*37+11),J=y,K=C.y+M,tt=y,X=c.y-M;F+=` C${J},${K} ${tt},${X} ${c.x},${c.y}`}return F}e(wt,"generateHorizontalBoundary");function Ct(n,o){let a=n/2,r=o*0.5,l=o,u=n*0.03;return[`M${a},${r}`,`C${a+u},${r+(l-r)*0.2}`,`${a-u*1.5},${r+(l-r)*0.55}`,`${a+u*0.5},${r+(l-r)*0.75}`,`C${a-u},${r+(l-r)*0.85}`,`${a+u*0.3},${r+(l-r)*0.95}`,`${a},${l}`].join(" ")}e(Ct,"generateCliffPath");function vt(n,o,a,r){return[`M${n-a},${o}`,`A${a},${r} 0 1,1 ${n+a},${o}`,`A${a},${r} 0 1,1 ${n-a},${o}`,"Z"].join(" ")}e(vt,"generateConfusionPath");var gt={complex:{model:"Probe → Sense → Respond",practice:"Emergent Practices"},complicated:{model:"Sense → Analyse → Respond",practice:"Good Practices"},clear:{model:"Sense → Categorise → Respond",practice:"Best Practices"},chaotic:{model:"Act → Sense → Respond",practice:"Novel Practices"},confusion:{model:"",practice:"Disorder"}},Rt=e((n,o)=>{let a=n/2,r=o/2;return{complex:{cx:a/2,cy:r/2,x:0,y:0,w:a,h:r},complicated:{cx:a+a/2,cy:r/2,x:a,y:0,w:a,h:r},chaotic:{cx:a/2,cy:r+r/2,x:0,y:r,w:a,h:r},clear:{cx:a+a/2,cy:r+r/2,x:a,y:r,w:a,h:r},confusion:{cx:a,cy:r,x:a*0.7,y:r*0.7,w:a*0.6,h:r*0.6}}},"getDomainLayouts"),Ft=e(()=>{let n=re(),o=h();return _(n,o.themeVariables).cynefin},"getCynefinDomainColors"),lt=3,Vt=e((n,o,a,r)=>{let l=r.db,u=l.getDomains(),at=l.getTransitions(),Z=l.getDiagramTitle(),f=l.getAccTitle(),F=l.getAccDescription(),i=l.getConfig(),C=Ft();t.debug("Rendering Cynefin diagram");let{width:c,height:y,padding:P,showDomainDescriptions:M,boundaryAmplitude:J}=i,K=c+P*2,tt=y+P*2,X={complex:C.complexBg,complicated:C.complicatedBg,clear:C.clearBg,chaotic:C.chaoticBg,confusion:C.confusionBg},V=I(o);if(S(V,tt,K,i.useMaxWidth??!0),V.attr("viewBox",`0 0 ${K} ${tt}`),f)V.append("title").text(f);if(F)V.append("desc").text(F);let E=V.append("g").attr("transform",`translate(${P}, ${P})`),et=Rt(c,y),dt=$t(i.seed,o),Dt=E.append("g").attr("class","cynefin-backgrounds"),st=["complex","complicated","chaotic","clear"];for(let d of st){let s=et[d];Dt.append("rect").attr("class","cynefinDomain").attr("x",s.x).attr("y",s.y).attr("width",s.w).attr("height",s.h).attr("fill",X[d]).attr("fill-opacity",0.4).attr("stroke","none")}let ct=E.append("g").attr("class","cynefin-boundaries");ct.append("path").attr("class","cynefinBoundary").attr("d",bt(c,y,dt,J)).attr("fill","none"),ct.append("path").attr("class","cynefinBoundary").attr("d",wt(c,y,dt+100,J)).attr("fill","none"),ct.append("path").attr("class","cynefinCliff").attr("d",Ct(c,y)).attr("fill","none");let kt=c*0.15,Tt=y*0.15;E.append("path").attr("class","cynefinConfusion").attr("d",vt(c/2,y/2,kt,Tt)).attr("fill",X.confusion).attr("fill-opacity",0.5);let ft=E.append("g").attr("class","cynefin-labels");for(let d of st){let s=et[d];ft.append("text").attr("class","cynefinDomainLabel").attr("x",s.cx).attr("y",M?s.cy-30:s.cy).attr("text-anchor","middle").attr("dominant-baseline","middle").text(d.charAt(0).toUpperCase()+d.slice(1))}if(ft.append("text").attr("class","cynefinDomainLabel").attr("x",c/2).attr("y",M?y/2-10:y/2).attr("text-anchor","middle").attr("dominant-baseline","middle").text("Confusion"),M){let d=E.append("g").attr("class","cynefin-subtitles");for(let s of st){let T=et[s],k=gt[s];d.append("text").attr("class","cynefinSubtitle").attr("x",T.cx).attr("y",T.cy-10).attr("text-anchor","middle").attr("dominant-baseline","middle").text(k.model),d.append("text").attr("class","cynefinSubtitle").attr("x",T.cx).attr("y",T.cy+5).attr("text-anchor","middle").attr("dominant-baseline","middle").text(k.practice)}d.append("text").attr("class","cynefinSubtitle").attr("x",c/2).attr("y",y/2+8).attr("text-anchor","middle").attr("dominant-baseline","middle").text(gt.confusion.practice)}let mt=E.append("g").attr("class","cynefin-items"),H=26,pt=10,At=["complex","complicated","chaotic","clear","confusion"];for(let d of At){let s=u.get(d);if(!s||s.items.length===0)continue;let T=et[d],k=d==="confusion",j=s.items,q=0;if(k&&s.items.length>lt)q=s.items.length-lt,j=s.items.slice(0,lt);let G;if(k){let L=M?22:14;G=T.cy+L}else G=T.cy+(M?25:15);if([...j].forEach((L,Y)=>{let W=G+Y*(H+4),O=mt.append("g"),U=O.append("text").attr("class","cynefinItemText").attr("x",0).attr("y",H/2).attr("text-anchor","middle").attr("dominant-baseline","central").text(L.label),N=L.label.length*7,z=U.node();if(z&&typeof z.getBBox==="function"){let rt=z.getBBox();if(rt.width>0)N=rt.width}let R=N+pt*2,Q=T.cx-R/2;O.attr("transform",`translate(${Q}, ${W})`),O.insert("rect","text").attr("class","cynefinItem").attr("x",0).attr("y",0).attr("width",R).attr("height",H).attr("rx",4).attr("ry",4).attr("fill",X[d]).attr("fill-opacity",0.95),U.attr("x",R/2).attr("y",H/2)}),q>0){let L=G+j.length*(H+4),Y=`+${q} more`,W=mt.append("g"),O=W.append("text").attr("class","cynefinItemText").attr("x",0).attr("y",H/2).attr("text-anchor","middle").attr("dominant-baseline","central").text(Y),U=Y.length*7,N=O.node();if(N&&typeof N.getBBox==="function"){let Q=N.getBBox();if(Q.width>0)U=Q.width}let z=U+pt*2,R=T.cx-z/2;W.attr("transform",`translate(${R}, ${L})`),W.insert("rect","text").attr("class","cynefinItemOverflow").attr("x",0).attr("y",0).attr("width",z).attr("height",H).attr("rx",4).attr("ry",4).attr("fill",X[d]).attr("fill-opacity",0.6),O.attr("x",z/2).attr("y",H/2)}}if(at.length>0){let d=V.select("defs").empty()?V.append("defs"):V.select("defs"),s=`cynefin-arrow-${o}`;d.append("marker").attr("id",s).attr("viewBox","0 0 10 10").attr("refX",9).attr("refY",5).attr("markerWidth",6).attr("markerHeight",6).attr("orient","auto-start-reverse").append("path").attr("d","M 0 0 L 10 5 L 0 10 z").attr("class","cynefinArrowHead");let T=E.append("g").attr("class","cynefin-arrows");at.forEach((k)=>{let j=et[k.from],q=et[k.to];if(!j||!q)return;if(k.from===k.to){t.warn(`Cynefin renderer: skipping self-loop on domain "${k.from}"`);return}let{cx:G,cy:L}=j,{cx:Y,cy:W}=q,O=(G+Y)/2,U=(L+W)/2,N=Y-G,z=W-L,R=Math.sqrt(N*N+z*z),Q=R*0.15,rt=-z/R,Bt=N/R,yt=O+rt*Q,ut=U+Bt*Q;if(T.append("path").attr("class","cynefinArrowLine").attr("d",`M${G},${L} Q${yt},${ut} ${Y},${W}`).attr("fill","none").attr("marker-end",`url(#${s})`),k.label)T.append("text").attr("class","cynefinArrowLabel").attr("x",yt).attr("y",ut-6).attr("text-anchor","middle").attr("dominant-baseline","auto").text(k.label)})}if(Z)E.append("text").attr("class","cynefinTitle").attr("x",c/2).attr("y",-P/2).attr("text-anchor","middle").attr("dominant-baseline","middle").text(Z)},"draw"),_t={draw:Vt},Et=e(()=>{let n=re(),o=h();return _(n,o.themeVariables).cynefin},"getCynefinTheme"),Ht=e(()=>{let n=Et();return`
	.cynefinDomain {
		stroke: none;
	}
	.cynefinDomainLabel {
		font-size: ${n.domainFontSize}px;
		font-weight: bold;
		fill: ${n.labelColor};
	}
	.cynefinSubtitle {
		font-size: ${n.itemFontSize-1}px;
		fill: ${n.textColor};
		font-style: italic;
	}
	.cynefinItem {
		fill-opacity: 0.95;
		stroke: ${n.boundaryColor};
		stroke-width: 1;
	}
	.cynefinItemText {
		font-size: ${n.itemFontSize}px;
		fill: ${n.textColor};
	}
	.cynefinItemOverflow {
		fill-opacity: 0.6;
		stroke: ${n.boundaryColor};
		stroke-width: 1;
		stroke-dasharray: 3 2;
	}
	.cynefinBoundary {
		stroke: ${n.boundaryColor};
		stroke-width: ${n.boundaryWidth};
		stroke-dasharray: 6 3;
	}
	.cynefinCliff {
		stroke: ${n.cliffColor};
		stroke-width: ${n.cliffWidth};
	}
	.cynefinConfusion {
		stroke: ${n.boundaryColor};
		stroke-width: 1.5;
		stroke-dasharray: 4 2;
	}
	.cynefinArrowLine {
		stroke: ${n.arrowColor};
		stroke-width: ${n.arrowWidth};
		fill: none;
	}
	.cynefinArrowHead {
		fill: ${n.arrowColor};
		stroke: none;
	}
	.cynefinArrowLabel {
		font-size: ${n.itemFontSize-1}px;
		fill: ${n.textColor};
	}
	.cynefinTitle {
		font-size: ${n.domainFontSize+2}px;
		font-weight: bold;
		fill: ${n.labelColor};
	}
	`},"styles"),Gt=Ht,Zt={parser:Wt,db:it,renderer:_t,styles:Gt};export{Zt as diagram};
