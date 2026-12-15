import{e,S,p,g,A,m,v,w,b,r,s,Xe}from"./chunk-scvyvgbm.js";import"./chunk-3wccgh0t.js";import{At,Er,Di,be}from"./chunk-fqf8d2ct.js";import{ue}from"./chunk-nxvvhkzn.js";var nt=function(){var t=e(function(y,a,l,c){for(l=l||{},c=y.length;c--;l[y[c]]=a);return l},"o"),i=[6,8,10,11,12,14,16,17,18],o=[1,9],k=[1,10],n=[1,11],d=[1,12],_=[1,13],h=[1,14],T={trace:e(function(){},"trace"),yy:{},symbols_:{error:2,start:3,journey:4,document:5,EOF:6,line:7,SPACE:8,statement:9,NEWLINE:10,title:11,acc_title:12,acc_title_value:13,acc_descr:14,acc_descr_value:15,acc_descr_multiline_value:16,section:17,taskName:18,taskData:19,$accept:0,$end:1},terminals_:{2:"error",4:"journey",6:"EOF",8:"SPACE",10:"NEWLINE",11:"title",12:"acc_title",13:"acc_title_value",14:"acc_descr",15:"acc_descr_value",16:"acc_descr_multiline_value",17:"section",18:"taskName",19:"taskData"},productions_:[0,[3,3],[5,0],[5,2],[7,2],[7,1],[7,1],[7,1],[9,1],[9,2],[9,2],[9,1],[9,1],[9,2]],performAction:e(function(a,l,c,f,x,u,I){var C=u.length-1;switch(x){case 1:return u[C-1];case 2:this.$=[];break;case 3:u[C-1].push(u[C]),this.$=u[C-1];break;case 4:case 5:this.$=u[C];break;case 6:case 7:this.$=[];break;case 8:f.setDiagramTitle(u[C].substr(6)),this.$=u[C].substr(6);break;case 9:this.$=u[C].trim(),f.setAccTitle(this.$);break;case 10:case 11:this.$=u[C].trim(),f.setAccDescription(this.$);break;case 12:f.addSection(u[C].substr(8)),this.$=u[C].substr(8);break;case 13:f.addTask(u[C-1],u[C]),this.$="task";break}},"anonymous"),table:[{3:1,4:[1,2]},{1:[3]},t(i,[2,2],{5:3}),{6:[1,4],7:5,8:[1,6],9:7,10:[1,8],11:o,12:k,14:n,16:d,17:_,18:h},t(i,[2,7],{1:[2,1]}),t(i,[2,3]),{9:15,11:o,12:k,14:n,16:d,17:_,18:h},t(i,[2,5]),t(i,[2,6]),t(i,[2,8]),{13:[1,16]},{15:[1,17]},t(i,[2,11]),t(i,[2,12]),{19:[1,18]},t(i,[2,4]),t(i,[2,9]),t(i,[2,10]),t(i,[2,13])],defaultActions:{},parseError:e(function(a,l){if(l.recoverable)this.trace(a);else{var c=Error(a);throw c.hash=l,c}},"parseError"),parse:e(function(a){var l=this,c=[0],f=[],x=[null],u=[],I=this.table,C="",z=0,ot=0,ct=0,_t=2,ht=1,vt=u.slice.call(arguments,1),P=Object.create(this.lexer),O={yy:{}};for(var Q in this.yy)if(Object.prototype.hasOwnProperty.call(this.yy,Q))O.yy[Q]=this.yy[Q];if(P.setInput(a,O.yy),O.yy.lexer=P,O.yy.parser=this,typeof P.yylloc>"u")P.yylloc={};var D=P.yylloc;u.push(D);var wt=P.options&&P.options.ranges;if(typeof O.yy.parseError==="function")this.parseError=O.yy.parseError;else this.parseError=Object.getPrototypeOf(this).parseError;function Tt(R){c.length=c.length-2*R,x.length=x.length-R,u.length=u.length-R}e(Tt,"popStack");function ut(){var R=f.pop()||P.lex()||ht;if(typeof R!=="number"){if(R instanceof Array)f=R,R=f.pop();R=l.symbols_[R]||R}return R}e(ut,"lex");var F,tt,Y,V,Gt,et,q={},Z,j,yt,J;while(!0){if(Y=c[c.length-1],this.defaultActions[Y])V=this.defaultActions[Y];else{if(F===null||typeof F>"u")F=ut();V=I[Y]&&I[Y][F]}if(typeof V>"u"||!V.length||!V[0]){var rt="";J=[];for(Z in I[Y])if(this.terminals_[Z]&&Z>_t)J.push("'"+this.terminals_[Z]+"'");if(P.showPosition)rt="Parse error on line "+(z+1)+`:
`+P.showPosition()+`
Expecting `+J.join(", ")+", got '"+(this.terminals_[F]||F)+"'";else rt="Parse error on line "+(z+1)+": Unexpected "+(F==ht?"end of input":"'"+(this.terminals_[F]||F)+"'");this.parseError(rt,{text:P.match,token:this.terminals_[F]||F,line:P.yylineno,loc:D,expected:J})}if(V[0]instanceof Array&&V.length>1)throw Error("Parse Error: multiple actions possible at state: "+Y+", token: "+F);switch(V[0]){case 1:if(c.push(F),x.push(P.yytext),u.push(P.yylloc),c.push(V[1]),F=null,!tt){if(ot=P.yyleng,C=P.yytext,z=P.yylineno,D=P.yylloc,ct>0)ct--}else F=tt,tt=null;break;case 2:if(j=this.productions_[V[1]][1],q.$=x[x.length-j],q._$={first_line:u[u.length-(j||1)].first_line,last_line:u[u.length-1].last_line,first_column:u[u.length-(j||1)].first_column,last_column:u[u.length-1].last_column},wt)q._$.range=[u[u.length-(j||1)].range[0],u[u.length-1].range[1]];if(et=this.performAction.apply(q,[C,ot,z,O.yy,V[1],x,u].concat(vt)),typeof et<"u")return et;if(j)c=c.slice(0,-1*j*2),x=x.slice(0,-1*j),u=u.slice(0,-1*j);c.push(this.productions_[V[1]][0]),x.push(q.$),u.push(q._$),yt=I[c[c.length-2]][c[c.length-1]],c.push(yt);break;case 3:return!0}}return!0},"parse")},M=function(){var y={EOF:1,parseError:e(function(l,c){if(this.yy.parser)this.yy.parser.parseError(l,c);else throw Error(l)},"parseError"),setInput:e(function(a,l){if(this.yy=l||this.yy||{},this._input=a,this._more=this._backtrack=this.done=!1,this.yylineno=this.yyleng=0,this.yytext=this.matched=this.match="",this.conditionStack=["INITIAL"],this.yylloc={first_line:1,first_column:0,last_line:1,last_column:0},this.options.ranges)this.yylloc.range=[0,0];return this.offset=0,this},"setInput"),input:e(function(){var a=this._input[0];this.yytext+=a,this.yyleng++,this.offset++,this.match+=a,this.matched+=a;var l=a.match(/(?:\r\n?|\n).*/g);if(l)this.yylineno++,this.yylloc.last_line++;else this.yylloc.last_column++;if(this.options.ranges)this.yylloc.range[1]++;return this._input=this._input.slice(1),a},"input"),unput:e(function(a){var l=a.length,c=a.split(/(?:\r\n?|\n)/g);this._input=a+this._input,this.yytext=this.yytext.substr(0,this.yytext.length-l),this.offset-=l;var f=this.match.split(/(?:\r\n?|\n)/g);if(this.match=this.match.substr(0,this.match.length-1),this.matched=this.matched.substr(0,this.matched.length-1),c.length-1)this.yylineno-=c.length-1;var x=this.yylloc.range;if(this.yylloc={first_line:this.yylloc.first_line,last_line:this.yylineno+1,first_column:this.yylloc.first_column,last_column:c?(c.length===f.length?this.yylloc.first_column:0)+f[f.length-c.length].length-c[0].length:this.yylloc.first_column-l},this.options.ranges)this.yylloc.range=[x[0],x[0]+this.yyleng-l];return this.yyleng=this.yytext.length,this},"unput"),more:e(function(){return this._more=!0,this},"more"),reject:e(function(){if(this.options.backtrack_lexer)this._backtrack=!0;else return this.parseError("Lexical error on line "+(this.yylineno+1)+`. You can only invoke reject() in the lexer when the lexer is of the backtracking persuasion (options.backtrack_lexer = true).
`+this.showPosition(),{text:"",token:null,line:this.yylineno});return this},"reject"),less:e(function(a){this.unput(this.match.slice(a))},"less"),pastInput:e(function(){var a=this.matched.substr(0,this.matched.length-this.match.length);return(a.length>20?"...":"")+a.substr(-20).replace(/\n/g,"")},"pastInput"),upcomingInput:e(function(){var a=this.match;if(a.length<20)a+=this._input.substr(0,20-a.length);return(a.substr(0,20)+(a.length>20?"...":"")).replace(/\n/g,"")},"upcomingInput"),showPosition:e(function(){var a=this.pastInput(),l=Array(a.length+1).join("-");return a+this.upcomingInput()+`
`+l+"^"},"showPosition"),test_match:e(function(a,l){var c,f,x;if(this.options.backtrack_lexer){if(x={yylineno:this.yylineno,yylloc:{first_line:this.yylloc.first_line,last_line:this.last_line,first_column:this.yylloc.first_column,last_column:this.yylloc.last_column},yytext:this.yytext,match:this.match,matches:this.matches,matched:this.matched,yyleng:this.yyleng,offset:this.offset,_more:this._more,_input:this._input,yy:this.yy,conditionStack:this.conditionStack.slice(0),done:this.done},this.options.ranges)x.yylloc.range=this.yylloc.range.slice(0)}if(f=a[0].match(/(?:\r\n?|\n).*/g),f)this.yylineno+=f.length;if(this.yylloc={first_line:this.yylloc.last_line,last_line:this.yylineno+1,first_column:this.yylloc.last_column,last_column:f?f[f.length-1].length-f[f.length-1].match(/\r?\n?/)[0].length:this.yylloc.last_column+a[0].length},this.yytext+=a[0],this.match+=a[0],this.matches=a,this.yyleng=this.yytext.length,this.options.ranges)this.yylloc.range=[this.offset,this.offset+=this.yyleng];if(this._more=!1,this._backtrack=!1,this._input=this._input.slice(a[0].length),this.matched+=a[0],c=this.performAction.call(this,this.yy,this,l,this.conditionStack[this.conditionStack.length-1]),this.done&&this._input)this.done=!1;if(c)return c;else if(this._backtrack){for(var u in x)this[u]=x[u];return!1}return!1},"test_match"),next:e(function(){if(this.done)return this.EOF;if(!this._input)this.done=!0;var a,l,c,f;if(!this._more)this.yytext="",this.match="";var x=this._currentRules();for(var u=0;u<x.length;u++)if(c=this._input.match(this.rules[x[u]]),c&&(!l||c[0].length>l[0].length)){if(l=c,f=u,this.options.backtrack_lexer)if(a=this.test_match(c,x[u]),a!==!1)return a;else if(this._backtrack){l=!1;continue}else return!1;else if(!this.options.flex)break}if(l){if(a=this.test_match(l,x[f]),a!==!1)return a;return!1}if(this._input==="")return this.EOF;else return this.parseError("Lexical error on line "+(this.yylineno+1)+`. Unrecognized text.
`+this.showPosition(),{text:"",token:null,line:this.yylineno})},"next"),lex:e(function(){var l=this.next();if(l)return l;else return this.lex()},"lex"),begin:e(function(l){this.conditionStack.push(l)},"begin"),popState:e(function(){var l=this.conditionStack.length-1;if(l>0)return this.conditionStack.pop();else return this.conditionStack[0]},"popState"),_currentRules:e(function(){if(this.conditionStack.length&&this.conditionStack[this.conditionStack.length-1])return this.conditions[this.conditionStack[this.conditionStack.length-1]].rules;else return this.conditions.INITIAL.rules},"_currentRules"),topState:e(function(l){if(l=this.conditionStack.length-1-Math.abs(l||0),l>=0)return this.conditionStack[l];else return"INITIAL"},"topState"),pushState:e(function(l){this.begin(l)},"pushState"),stateStackSize:e(function(){return this.conditionStack.length},"stateStackSize"),options:{"case-insensitive":!0},performAction:e(function(l,c,f,x){var u=x;switch(f){case 0:break;case 1:break;case 2:return 10;case 3:break;case 4:break;case 5:return 4;case 6:return 11;case 7:return this.begin("acc_title"),12;break;case 8:return this.popState(),"acc_title_value";break;case 9:return this.begin("acc_descr"),14;break;case 10:return this.popState(),"acc_descr_value";break;case 11:this.begin("acc_descr_multiline");break;case 12:this.popState();break;case 13:return"acc_descr_multiline_value";case 14:return 17;case 15:return 18;case 16:return 19;case 17:return":";case 18:return 6;case 19:return"INVALID"}},"anonymous"),rules:[/^(?:%(?!\{)[^\n]*)/i,/^(?:[^\}]%%[^\n]*)/i,/^(?:[\n]+)/i,/^(?:\s+)/i,/^(?:#[^\n]*)/i,/^(?:journey\b)/i,/^(?:title\s[^#\n;]+)/i,/^(?:accTitle\s*:\s*)/i,/^(?:(?!\n||)*[^\n]*)/i,/^(?:accDescr\s*:\s*)/i,/^(?:(?!\n||)*[^\n]*)/i,/^(?:accDescr\s*\{\s*)/i,/^(?:[\}])/i,/^(?:[^\}]*)/i,/^(?:section\s[^#:\n;]+)/i,/^(?:[^#:\n;]+)/i,/^(?::[^#\n;]+)/i,/^(?::)/i,/^(?:$)/i,/^(?:.)/i],conditions:{acc_descr_multiline:{rules:[12,13],inclusive:!1},acc_descr:{rules:[10],inclusive:!1},acc_title:{rules:[8],inclusive:!1},INITIAL:{rules:[0,1,2,3,4,5,6,7,9,11,14,15,16,17,18,19],inclusive:!0}}};return y}();T.lexer=M;function E(){this.yy={}}return e(E,"Parser"),E.prototype=T,T.Parser=E,new E}();nt.parser=nt;var St=nt,X="",at=[],G=[],H=[],$t=e(function(){at.length=0,G.length=0,X="",H.length=0,p()},"clear"),Mt=e(function(t){X=t,at.push(t)},"addSection"),Et=e(function(){return at},"getSections"),Ct=e(function(){let t=dt(),i=100,o=0;while(!t&&o<i)t=dt(),o++;return G.push(...H),G},"getTasks"),Pt=e(function(){let t=[];return G.forEach((o)=>{if(o.people)t.push(...o.people)}),[...new Set(t)].sort()},"updateActors"),It=e(function(t,i){let o=i.substr(1).split(":"),k=0,n=[];if(o.length===1)k=Number(o[0]),n=[];else k=Number(o[0]),n=o[1].split(",");let d=n.map((h)=>h.trim()),_={section:X,type:X,people:d,task:t,score:k};H.push(_)},"addTask"),Ft=e(function(t){let i={section:X,type:X,description:t,task:t,classes:[]};G.push(i)},"addTaskOrg"),dt=e(function(){let t=e(function(o){return H[o].processed},"compileTask"),i=!0;for(let[o,k]of H.entries())t(o),i=i&&k.processed;return i},"compileTasks"),Vt=e(function(){return Pt()},"getActors"),ft={getConfig:e(()=>r().journey,"getConfig"),clear:$t,setDiagramTitle:w,getDiagramTitle:b,setAccTitle:g,getAccTitle:A,setAccDescription:m,getAccDescription:v,addSection:Mt,getSections:Et,getTasks:Ct,addTask:It,addTaskOrg:Ft,getActors:Vt},Rt=e((t)=>`.label {
    font-family: ${t.fontFamily};
    color: ${t.textColor};
  }
  .mouth {
    stroke: #666;
  }

  line {
    stroke: ${t.textColor}
  }

  .legend {
    fill: ${t.textColor};
    font-family: ${t.fontFamily};
  }

  .label text {
    fill: #333;
  }
  .label {
    color: ${t.textColor}
  }

  .face {
    ${t.faceColor?`fill: ${t.faceColor}`:"fill: #FFF8DC"};
    stroke: #999;
  }

  .node rect,
  .node circle,
  .node ellipse,
  .node polygon,
  .node path {
    fill: ${t.mainBkg};
    stroke: ${t.nodeBorder};
    stroke-width: 1px;
  }

  .node .label {
    text-align: center;
  }
  .node.clickable {
    cursor: pointer;
  }

  .arrowheadPath {
    fill: ${t.arrowheadColor};
  }

  .edgePaths .path {
    stroke: ${t.lineColor};
    stroke-width: 1.5px;
  }

  .flowchart-link {
    stroke: ${t.lineColor};
    fill: none;
  }

  .edgeLabel {
    background-color: ${t.edgeLabelBackground};
    rect {
      opacity: 0.5;
    }
    text-align: center;
  }

  .cluster rect {
  }

  .cluster text {
    fill: ${t.titleColor};
  }

  div.mermaidTooltip {
    position: absolute;
    text-align: center;
    max-width: 200px;
    padding: 2px;
    font-family: ${t.fontFamily};
    font-size: 12px;
    background: ${t.tertiaryColor};
    border: 1px solid ${t.border2};
    border-radius: 2px;
    pointer-events: none;
    z-index: 100;
  }

  .task-type-0, .section-type-0  {
    ${t.fillType0?`fill: ${t.fillType0}`:""};
  }
  .task-type-1, .section-type-1  {
    ${t.fillType0?`fill: ${t.fillType1}`:""};
  }
  .task-type-2, .section-type-2  {
    ${t.fillType0?`fill: ${t.fillType2}`:""};
  }
  .task-type-3, .section-type-3  {
    ${t.fillType0?`fill: ${t.fillType3}`:""};
  }
  .task-type-4, .section-type-4  {
    ${t.fillType0?`fill: ${t.fillType4}`:""};
  }
  .task-type-5, .section-type-5  {
    ${t.fillType0?`fill: ${t.fillType5}`:""};
  }
  .task-type-6, .section-type-6  {
    ${t.fillType0?`fill: ${t.fillType6}`:""};
  }
  .task-type-7, .section-type-7  {
    ${t.fillType0?`fill: ${t.fillType7}`:""};
  }

  .actor-0 {
    ${t.actor0?`fill: ${t.actor0}`:""};
  }
  .actor-1 {
    ${t.actor1?`fill: ${t.actor1}`:""};
  }
  .actor-2 {
    ${t.actor2?`fill: ${t.actor2}`:""};
  }
  .actor-3 {
    ${t.actor3?`fill: ${t.actor3}`:""};
  }
  .actor-4 {
    ${t.actor4?`fill: ${t.actor4}`:""};
  }
  .actor-5 {
    ${t.actor5?`fill: ${t.actor5}`:""};
  }
  ${ue()}
`,"getStyles"),Lt=Rt,lt=e(function(t,i){return At(t,i)},"drawRect"),Bt=e(function(t,i){let k=t.append("circle").attr("cx",i.cx).attr("cy",i.cy).attr("class","face").attr("r",15).attr("stroke-width",2).attr("overflow","visible"),n=t.append("g");n.append("circle").attr("cx",i.cx-5).attr("cy",i.cy-5).attr("r",1.5).attr("stroke-width",2).attr("fill","#666").attr("stroke","#666"),n.append("circle").attr("cx",i.cx+5).attr("cy",i.cy-5).attr("r",1.5).attr("stroke-width",2).attr("fill","#666").attr("stroke","#666");function d(T){let M=Xe().startAngle(Math.PI/2).endAngle(3*(Math.PI/2)).innerRadius(7.5).outerRadius(6.8181818181818175);T.append("path").attr("class","mouth").attr("d",M).attr("transform","translate("+i.cx+","+(i.cy+2)+")")}e(d,"smile");function _(T){let M=Xe().startAngle(3*Math.PI/2).endAngle(5*(Math.PI/2)).innerRadius(7.5).outerRadius(6.8181818181818175);T.append("path").attr("class","mouth").attr("d",M).attr("transform","translate("+i.cx+","+(i.cy+7)+")")}e(_,"sad");function h(T){T.append("line").attr("class","mouth").attr("stroke",2).attr("x1",i.cx-5).attr("y1",i.cy+7).attr("x2",i.cx+5).attr("y2",i.cy+7).attr("class","mouth").attr("stroke-width","1px").attr("stroke","#666")}if(e(h,"ambivalent"),i.score>3)d(n);else if(i.score<3)_(n);else h(n);return k},"drawFace"),mt=e(function(t,i){let o=t.append("circle");if(o.attr("cx",i.cx),o.attr("cy",i.cy),o.attr("class","actor-"+i.pos),o.attr("fill",i.fill),o.attr("stroke",i.stroke),o.attr("r",i.r),o.class!==void 0)o.attr("class",o.class);if(i.title!==void 0)o.append("title").text(i.title);return o},"drawCircle"),xt=e(function(t,i){return Di(t,i)},"drawText"),jt=e(function(t,i){function o(n,d,_,h,T){return n+","+d+" "+(n+_)+","+d+" "+(n+_)+","+(d+h-T)+" "+(n+_-T*1.2)+","+(d+h)+" "+n+","+(d+h)}e(o,"genPoints");let k=t.append("polygon");k.attr("points",o(i.x,i.y,50,20,7)),k.attr("class","labelBox"),i.y=i.y+i.labelMargin,i.x=i.x+0.5*i.labelMargin,xt(t,i)},"drawLabel"),Nt=e(function(t,i,o){let k=t.append("g"),n=be();n.x=i.x,n.y=i.y,n.fill=i.fill,n.width=o.width*i.taskCount+o.diagramMarginX*(i.taskCount-1),n.height=o.height,n.class="journey-section section-type-"+i.num,n.rx=3,n.ry=3,lt(k,n),kt(o)(i.text,k,n.x,n.y,n.width,n.height,{class:"journey-section section-type-"+i.num},o,i.colour)},"drawSection"),st=-1,zt=e(function(t,i,o,k){let n=i.x+o.width/2,d=t.append("g");st++;let _=450;d.append("line").attr("id",k+"-task"+st).attr("x1",n).attr("y1",i.y).attr("x2",n).attr("y2",_).attr("class","task-line").attr("stroke-width","1px").attr("stroke-dasharray","4 2").attr("stroke","#666"),Bt(d,{cx:n,cy:300+(5-i.score)*30,score:i.score});let h=be();h.x=i.x,h.y=i.y,h.fill=i.fill,h.width=o.width,h.height=o.height,h.class="task task-type-"+i.num,h.rx=3,h.ry=3,lt(d,h);let T=i.x+14;i.people.forEach((M)=>{let E=i.actors[M].color,y={cx:T,cy:i.y,r:7,fill:E,stroke:"#000",title:M,pos:i.actors[M].position};mt(d,y),T+=10}),kt(o)(i.task,d,h.x,h.y,h.width,h.height,{class:"task"},o,i.colour)},"drawTask"),Wt=e(function(t,i){Er(t,i)},"drawBackgroundRect"),kt=function(){function t(n,d,_,h,T,M,E,y){let a=d.append("text").attr("x",_+T/2).attr("y",h+M/2+5).style("font-color",y).style("text-anchor","middle").text(n);k(a,E)}e(t,"byText");function i(n,d,_,h,T,M,E,y,a){let{taskFontSize:l,taskFontFamily:c}=y,f=n.split(/<br\s*\/?>/gi);for(let x=0;x<f.length;x++){let u=x*l-l*(f.length-1)/2,I=d.append("text").attr("x",_+T/2).attr("y",h).attr("fill",a).style("text-anchor","middle").style("font-size",l).style("font-family",c);I.append("tspan").attr("x",_+T/2).attr("dy",u).text(f[x]),I.attr("y",h+M/2).attr("dominant-baseline","central").attr("alignment-baseline","central"),k(I,E)}}e(i,"byTspan");function o(n,d,_,h,T,M,E,y){let a=d.append("switch"),c=a.append("foreignObject").attr("x",_).attr("y",h).attr("width",T).attr("height",M).attr("position","fixed").append("xhtml:div").style("display","table").style("height","100%").style("width","100%");c.append("div").attr("class","label").style("display","table-cell").style("text-align","center").style("vertical-align","middle").text(n),i(n,a,_,h,T,M,E,y),k(c,E)}e(o,"byFo");function k(n,d){for(let _ in d)if(_ in d)n.attr(_,d[_])}return e(k,"_setTextAttrs"),function(n){return n.textPlacement==="fo"?o:n.textPlacement==="old"?t:i}}(),Ot=e(function(t,i){st=-1,t.append("defs").append("marker").attr("id",i+"-arrowhead").attr("refX",5).attr("refY",2).attr("markerWidth",6).attr("markerHeight",4).attr("orient","auto").append("path").attr("d","M 0,0 V 4 L6,2 Z")},"initGraphics"),U={drawRect:lt,drawCircle:mt,drawSection:Nt,drawText:xt,drawLabel:jt,drawTask:zt,drawBackgroundRect:Wt,initGraphics:Ot},Yt=e(function(t){Object.keys(t).forEach(function(o){B[o]=t[o]})},"setConf"),N={},K=0;function bt(t){let i=r().journey,o=i.maxLabelWidth;K=0;let k=60;Object.keys(N).forEach((n)=>{let d=N[n].color,_={cx:20,cy:k,r:7,fill:d,stroke:"#000",pos:N[n].position};U.drawCircle(t,_);let h=t.append("text").attr("visibility","hidden").text(n),T=h.node().getBoundingClientRect().width;h.remove();let M=[];if(T<=o)M=[n];else{let E=n.split(" "),y="";if(h=t.append("text").attr("visibility","hidden"),E.forEach((a)=>{let l=y?`${y} ${a}`:a;if(h.text(l),h.node().getBoundingClientRect().width>o){if(y)M.push(y);if(y=a,h.text(a),h.node().getBoundingClientRect().width>o){let f="";for(let x of a)if(f+=x,h.text(f+"-"),h.node().getBoundingClientRect().width>o)M.push(f.slice(0,-1)+"-"),f=x;y=f}}else y=l}),y)M.push(y);h.remove()}M.forEach((E,y)=>{let a={x:40,y:k+7+y*20,fill:"#666",text:E,textMargin:i.boxTextMargin??5},c=U.drawText(t,a).node().getBoundingClientRect().width;if(c>K&&c>i.leftMargin-c)K=c}),k+=Math.max(20,M.length*20)})}e(bt,"drawActorLegend");var B=r().journey,W=0,qt=e(function(t,i,o,k){let n=r(),d=n.journey.titleColor,_=n.journey.titleFontSize,h=n.journey.titleFontFamily,T=n.securityLevel,M;if(T==="sandbox")M=s("#i"+i);let E=T==="sandbox"?s(M.nodes()[0].contentDocument.body):s("body");L.init();let y=E.select("#"+i);U.initGraphics(y,i);let a=k.db.getTasks(),l=k.db.getDiagramTitle(),c=k.db.getActors();for(let z in N)delete N[z];let f=0;c.forEach((z)=>{N[z]={color:B.actorColours[f%B.actorColours.length],position:f},f++}),bt(y),W=B.leftMargin+K,L.insert(0,0,W,Object.keys(N).length*50),Xt(y,a,0,i);let x=L.getBounds();if(l)y.append("text").text(l).attr("x",W).attr("font-size",_).attr("font-weight","bold").attr("y",25).attr("fill",d).attr("font-family",h);let u=x.stopy-x.starty+2*B.diagramMarginY,I=W+x.stopx+2*B.diagramMarginX;S(y,u,I,B.useMaxWidth),y.append("line").attr("x1",W).attr("y1",B.height*4).attr("x2",I-W-4).attr("y2",B.height*4).attr("stroke-width",4).attr("stroke","black").attr("marker-end","url(#"+i+"-arrowhead)");let C=l?70:0;y.attr("viewBox",`${x.startx} -25 ${I} ${u+C}`),y.attr("preserveAspectRatio","xMinYMin meet"),y.attr("height",u+C+25)},"draw"),L={data:{startx:void 0,stopx:void 0,starty:void 0,stopy:void 0},verticalPos:0,sequenceItems:[],init:e(function(){this.sequenceItems=[],this.data={startx:void 0,stopx:void 0,starty:void 0,stopy:void 0},this.verticalPos=0},"init"),updateVal:e(function(t,i,o,k){if(t[i]===void 0)t[i]=o;else t[i]=k(o,t[i])},"updateVal"),updateBounds:e(function(t,i,o,k){let n=r().journey,d=this,_=0;function h(T){return e(function(E){_++;let y=d.sequenceItems.length-_+1;if(d.updateVal(E,"starty",i-y*n.boxMargin,Math.min),d.updateVal(E,"stopy",k+y*n.boxMargin,Math.max),d.updateVal(L.data,"startx",t-y*n.boxMargin,Math.min),d.updateVal(L.data,"stopx",o+y*n.boxMargin,Math.max),T!=="activation")d.updateVal(E,"startx",t-y*n.boxMargin,Math.min),d.updateVal(E,"stopx",o+y*n.boxMargin,Math.max),d.updateVal(L.data,"starty",i-y*n.boxMargin,Math.min),d.updateVal(L.data,"stopy",k+y*n.boxMargin,Math.max)},"updateItemBounds")}e(h,"updateFn"),this.sequenceItems.forEach(h())},"updateBounds"),insert:e(function(t,i,o,k){let n=Math.min(t,o),d=Math.max(t,o),_=Math.min(i,k),h=Math.max(i,k);this.updateVal(L.data,"startx",n,Math.min),this.updateVal(L.data,"starty",_,Math.min),this.updateVal(L.data,"stopx",d,Math.max),this.updateVal(L.data,"stopy",h,Math.max),this.updateBounds(n,_,d,h)},"insert"),bumpVerticalPos:e(function(t){this.verticalPos=this.verticalPos+t,this.data.stopy=this.verticalPos},"bumpVerticalPos"),getVerticalPos:e(function(){return this.verticalPos},"getVerticalPos"),getBounds:e(function(){return this.data},"getBounds")},{sectionFills:it,sectionColours:pt}=B,Xt=e(function(t,i,o,k){let n=r().journey,d="",_=n.height*2+n.diagramMarginY,h=o+_,T=0,M="#CCC",E="black",y=0;for(let[a,l]of i.entries()){if(d!==l.section){M=it[T%it.length],y=T%it.length,E=pt[T%pt.length];let f=0,x=l.section;for(let I=a;I<i.length;I++)if(i[I].section==x)f=f+1;else break;let u={x:a*n.taskMargin+a*n.width+W,y:50,text:l.section,fill:M,num:y,colour:E,taskCount:f};U.drawSection(t,u,n),d=l.section,T++}let c=l.people.reduce((f,x)=>{if(N[x])f[x]=N[x];return f},{});l.x=a*n.taskMargin+a*n.width+W,l.y=h,l.width=n.diagramMarginX,l.height=n.diagramMarginY,l.colour=E,l.fill=M,l.num=y,l.actors=c,U.drawTask(t,l,n,k),L.insert(l.x,l.y,l.x+l.width+n.taskMargin,450)}},"drawTasks"),gt={setConf:Yt,draw:qt},te={parser:St,db:ft,renderer:gt,styles:Lt,init:e((t)=>{gt.setConf(t.journey),ft.clear()},"init")};export{te as diagram};
