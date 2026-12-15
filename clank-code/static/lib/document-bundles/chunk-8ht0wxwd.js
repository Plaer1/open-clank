import{B}from"./chunk-jmw0hq46.js";import{e,t,x,h,S,p,g,A,m,v,w,b,I,_}from"./chunk-scvyvgbm.js";import"./chunk-3wccgh0t.js";import{D}from"./chunk-55n9jcfd.js";var j=x.packet,L=class{constructor(){this.packet=[],this.setAccTitle=g,this.getAccTitle=A,this.setDiagramTitle=w,this.getDiagramTitle=b,this.getAccDescription=v,this.setAccDescription=m}static{e(this,"PacketDB")}getConfig(){let r=_({...j,...h().packet});if(r.showBits)r.paddingY+=10;return r}getPacket(){return this.packet}pushWord(r){if(r.length>0)this.packet.push(r)}clear(){p(),this.packet=[]}},G=1e4,H=e((r,a)=>{B(r,a);let i=-1,s=[],l=1,{bitsPerRow:d}=a.getConfig();for(let{start:o,end:n,bits:k,label:y}of r.blocks){if(o!==void 0&&n!==void 0&&n<o)throw Error(`Packet block ${o} - ${n} is invalid. End must be greater than start.`);if(o??=i+1,o!==i+1)throw Error(`Packet block ${o} - ${n??o} is not contiguous. It should start from ${i+1}.`);if(k===0)throw Error(`Packet block ${o} is invalid. Cannot have a zero bit field.`);n??=o+(k??1)-1,k??=n-o+1,i=n,t.debug(`Packet block ${o} - ${i} with label ${y}`);while(s.length<=d+1&&a.getPacket().length<G){let[f,u]=K({start:o,end:n,bits:k,label:y},l,d);if(s.push(f),f.end+1===l*d)a.pushWord(s),s=[],l++;if(!u)break;({start:o,end:n,bits:k,label:y}=u)}}a.pushWord(s)},"populate"),K=e((r,a,i)=>{if(r.start===void 0)throw Error("start should have been set during first phase");if(r.end===void 0)throw Error("end should have been set during first phase");if(r.start>r.end)throw Error(`Block start ${r.start} is greater than block end ${r.end}.`);if(r.end+1<=a*i)return[r,void 0];let s=a*i-1,l=a*i;return[{start:r.start,end:s,label:r.label,bits:s-r.start},{start:l,end:r.end,label:r.label,bits:r.end-l}]},"getNextFittingBlock"),M={parser:{yy:void 0},parse:e(async(r)=>{let a=await D("packet",r),i=M.parser?.yy;if(!(i instanceof L))throw Error("parser.parser?.yy was not a PacketDB. This is due to a bug within Mermaid, please report this issue at https://github.com/mermaid-js/mermaid/issues.");t.debug(a),H(a,i)},"parse")},U=e((r,a,i,s)=>{let l=s.db,d=l.getConfig(),{rowHeight:o,paddingY:n,bitWidth:k,bitsPerRow:y}=d,f=l.getPacket(),u=l.getDiagramTitle(),E=o+n,c=E*(f.length+1)-(u?0:o),C=k*y+2,T=I(a);T.attr("viewBox",`0 0 ${C} ${c}`),S(T,c,C,d.useMaxWidth);for(let[W,z]of f.entries())X(T,z,W,d);T.append("text").text(u).attr("x",C/2).attr("y",c-E/2).attr("dominant-baseline","middle").attr("text-anchor","middle").attr("class","packetTitle")},"draw"),X=e((r,a,i,{rowHeight:s,paddingX:l,paddingY:d,bitWidth:o,bitsPerRow:n,showBits:k,bitOrder:y})=>{let f=r.append("g"),u=i*(s+d)+d,E=y==="descending";for(let c of a){let C=c.end-c.start+1,T=c.start%n,z=(E?n-T-C:T)*o+1,F=C*o-l;if(f.append("rect").attr("x",z).attr("y",u).attr("width",F).attr("height",s).attr("class","packetBlock"),f.append("text").attr("x",z+F/2).attr("y",u+s/2).attr("class","packetLabel").attr("dominant-baseline","middle").attr("text-anchor","middle").text(c.label),!k)continue;let[Y,O]=E?[c.end,c.start]:[c.start,c.end],P=C===1,N=u-2;if(f.append("text").attr("x",z+(P?F/2:0)).attr("y",N).attr("class","packetByte start").attr("dominant-baseline","auto").attr("text-anchor",P?"middle":"start").text(Y),!P)f.append("text").attr("x",z+F).attr("y",N).attr("class","packetByte end").attr("dominant-baseline","auto").attr("text-anchor","end").text(O)}},"drawWord"),q={draw:U},J={byteFontSize:"10px",startByteColor:"black",endByteColor:"black",labelColor:"black",labelFontSize:"12px",titleColor:"black",titleFontSize:"14px",blockStrokeColor:"black",blockStrokeWidth:"1",blockFillColor:"#efefef"},Q=e(({packet:r}={})=>{let a=_(J,r);return`
	.packetByte {
		font-size: ${a.byteFontSize};
	}
	.packetByte.start {
		fill: ${a.startByteColor};
	}
	.packetByte.end {
		fill: ${a.endByteColor};
	}
	.packetLabel {
		fill: ${a.labelColor};
		font-size: ${a.labelFontSize};
	}
	.packetTitle {
		fill: ${a.titleColor};
		font-size: ${a.titleFontSize};
	}
	.packetBlock {
		stroke: ${a.blockStrokeColor};
		stroke-width: ${a.blockStrokeWidth};
		fill: ${a.blockFillColor};
	}
	`},"styles"),ot={parser:M,get db(){return new L},renderer:q,styles:Q};export{ot as diagram};
