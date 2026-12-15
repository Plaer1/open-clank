import{B}from"./chunk-jmw0hq46.js";import{e,t,x,S,p,g,A,m,v,w,b,r,Xe,zi,I,he,_}from"./chunk-scvyvgbm.js";import"./chunk-3wccgh0t.js";import{D}from"./chunk-55n9jcfd.js";import{De}from"./chunk-c4jcf337.js";var it=x.pie,Z={sections:new Map,showData:!1,config:it},{sections:P,showData:j}=Z,ut=structuredClone(it),mt=e(()=>structuredClone(ut),"getConfig"),vt=e(()=>{P=new Map,j=Z.showData,p()},"clear"),St=e(({label:a,value:o})=>{if(o<0)throw Error(`"${a}" has invalid value: ${o}. Negative values are not allowed in pie charts. All slice values must be >= 0.`);if(!P.has(a))P.set(a,o),t.debug(`added new section: ${a}, with value: ${o}`)},"addSection"),xt=e(()=>P,"getSections"),wt=e((a)=>{j=a},"setShowData"),Ct=e(()=>j,"getShowData"),ot={getConfig:mt,clear:vt,setDiagramTitle:w,getDiagramTitle:b,setAccTitle:g,getAccTitle:A,setAccDescription:m,getAccDescription:v,addSection:St,getSections:xt,setShowData:wt,getShowData:Ct},$t=e((a,o)=>{B(a,o),o.setShowData(a.showData),a.sections.map(o.addSection)},"populateDb"),Dt={parse:e(async(a)=>{let o=await D("pie",a);t.debug(o),$t(o,ot)},"parse")},yt=e((a)=>`
  .pieCircle{
    stroke: ${a.pieStrokeColor};
    stroke-width : ${a.pieStrokeWidth};
    opacity : ${a.pieOpacity};
  }
  .pieCircle.highlighted{
    scale: 1.05;
    opacity: 1;
  }
  .pieCircle.highlightedOnHover:hover{
    transition-duration: 250ms;
    scale: 1.05;
    opacity: 1;
  }
  .pieOuterCircle{
    stroke: ${a.pieOuterStrokeColor};
    stroke-width: ${a.pieOuterStrokeWidth};
    fill: none;
  }
  .pieTitleText {
    text-anchor: middle;
    font-size: ${a.pieTitleTextSize};
    fill: ${a.pieTitleTextColor};
    font-family: ${a.fontFamily};
  }
  .slice {
    font-family: ${a.fontFamily};
    fill: ${a.pieSectionTextColor};
    font-size:${a.pieSectionTextSize};
    // fill: white;
  }
  .legend text {
    fill: ${a.pieLegendTextColor};
    font-family: ${a.fontFamily};
    font-size: ${a.pieLegendTextSize};
  }
`,"getStyles"),Tt=yt,bt=e((a)=>{let o=[...a.values()].reduce((c,z)=>c+z,0),q=[...a.entries()].map(([c,z])=>({label:c,value:z})).filter((c)=>c.value/o*100>=1);return zi().value((c)=>c.value).sort(null)(q)},"createPieArcs"),At=e((a,o,q,J)=>{t.debug(`rendering pie chart
`+a);let c=J.db,z=r(),y=_(c.getConfig(),z.pie),K=40,l=18,h=4,R=450,L=R,G=I(o),F=G.append("g");F.attr("transform","translate("+L/2+","+R/2+")");let{themeVariables:s}=z,[Q]=he(s.pieOuterStrokeWidth);Q??=2;let{legendPosition:nt,textPosition:Y}=y,lt=y.donutHole>0&&y.donutHole<=0.9?y.donutHole:0,T=Math.min(L,R)/2-K,st=Xe().innerRadius(lt*T).outerRadius(T),ct=Xe().innerRadius(T*Y).outerRadius(T*Y),O=F.append("g");O.append("circle").attr("cx",0).attr("cy",0).attr("r",T+Q/2).attr("class","pieOuterCircle");let H=c.getSections(),dt=bt(H),gt=[s.pie1,s.pie2,s.pie3,s.pie4,s.pie5,s.pie6,s.pie7,s.pie8,s.pie9,s.pie10,s.pie11,s.pie12],N=0;H.forEach((i)=>{N+=i});let tt=dt.filter((i)=>(i.data.value/N*100).toFixed(0)!=="0"),U=De(gt).domain([...H.keys()]);O.selectAll("mySlices").data(tt).enter().append("path").attr("d",st).attr("fill",(i)=>U(i.data.label)).attr("class",(i)=>{let n="pieCircle";if(y.highlightSlice==="hover")n+=" highlightedOnHover";else if(y.highlightSlice===i.data.label)n+=" highlighted";return n}),O.selectAll("mySlices").data(tt).enter().append("text").text((i)=>(i.data.value/N*100).toFixed(0)+"%").attr("transform",(i)=>"translate("+ct.centroid(i)+")").style("text-anchor","middle").attr("class","slice");let pt=F.append("text").text(c.getDiagramTitle()).attr("x",0).attr("y",-(R-50)/2).attr("class","pieTitleText"),W=[...H.entries()].map(([i,n])=>({label:i,value:n})),k=F.selectAll(".legend").data(W).enter().append("g").attr("class","legend");k.append("rect").attr("width",l).attr("height",l).style("fill",(i)=>U(i.label)).style("stroke",(i)=>U(i.label)),k.append("text").attr("x",l+h).attr("y",l-h).text((i)=>{if(c.getShowData())return`${i.label} [${i.value}]`;return i.label});let E=Math.max(...k.selectAll("text").nodes().map((i)=>i?.getBoundingClientRect().width??0)),M=R,V=L+K,d=l+h,X=W.length*d;switch(nt){case"center":k.attr("transform",(i,n)=>{let f=d*W.length/2,u=-E/2-(l+h),C=n*d-f;return"translate("+u+","+C+")"});break;case"top":M+=X,k.attr("transform",(i,n)=>{let f=T,u=-E/2-(l+h),C=n*d-f;return`translate(${u}, ${C})`}),O.attr("transform",()=>`translate(0, ${X+d})`);break;case"bottom":M+=X,k.attr("transform",(i,n)=>{let f=-T-d,u=-E/2-(l+h),C=n*d-f;return"translate("+u+","+C+")"});break;case"left":V+=l+h+E,k.attr("transform",(i,n)=>{let f=d*W.length/2,u=-T-(l+h),C=n*d-f;return"translate("+u+","+C+")"}),O.attr("transform",()=>`translate(${E+l+h}, 0)`);break;case"right":default:V+=l+h+E,k.attr("transform",(i,n)=>{let f=d*W.length/2,u=12*l,C=n*d-f;return"translate("+u+","+C+")"});break}let et=pt.node()?.getBoundingClientRect().width??0,ht=L/2-et/2,ft=L/2+et/2,at=Math.min(0,ht),rt=Math.max(V,ft)-at;G.attr("viewBox",`${at} 0 ${rt} ${M}`),S(G,M,rt,y.useMaxWidth)},"draw"),kt={draw:At},Mt={parser:Dt,db:ot,renderer:kt,styles:Tt};export{Mt as diagram};
