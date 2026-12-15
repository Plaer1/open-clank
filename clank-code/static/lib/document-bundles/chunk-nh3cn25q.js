import{e,t,u,p,g,A,m,v,w,b,r,s,q,H,G,Re,pi,C,X,J}from"./chunk-scvyvgbm.js";import{W}from"./chunk-3wccgh0t.js";import{Ye}from"./chunk-fqf8d2ct.js";import{tt}from"./chunk-qw9zaaa5.js";import{Y}from"./chunk-pgm5grjw.js";import{j}from"./chunk-ct077ask.js";var Ht=function(){var i=e(function(lt,d,k,l){for(k=k||{},l=lt.length;l--;k[lt[l]]=d);return k},"o"),a=[1,2],h=[1,3],n=[1,4],y=[2,4],S=[1,9],E=[1,11],_=[1,16],c=[1,17],L=[1,18],I=[1,19],M=[1,33],U=[1,20],Q=[1,21],P=[1,22],T=[1,23],z=[1,24],O=[1,26],st=[1,27],K=[1,28],rt=[1,29],F=[1,30],ot=[1,31],vt=[1,32],Dt=[1,35],Ct=[1,36],At=[1,37],xt=[1,38],ut=[1,34],D=[1,4,5,16,17,19,21,22,24,25,26,27,28,29,33,35,37,38,41,45,48,51,52,53,54,57],Lt=[1,4,5,14,15,16,17,19,21,22,24,25,26,27,28,29,33,35,37,38,39,40,41,45,48,51,52,53,54,57],Jt=[4,5,16,17,19,21,22,24,25,26,27,28,29,33,35,37,38,41,45,48,51,52,53,54,57],Bt={trace:e(function(){},"trace"),yy:{},symbols_:{error:2,start:3,SPACE:4,NL:5,SD:6,document:7,line:8,statement:9,classDefStatement:10,styleStatement:11,cssClassStatement:12,idStatement:13,DESCR:14,"-->":15,HIDE_EMPTY:16,scale:17,WIDTH:18,COMPOSIT_STATE:19,STRUCT_START:20,STRUCT_STOP:21,STATE_DESCR:22,AS:23,ID:24,FORK:25,JOIN:26,CHOICE:27,CONCURRENT:28,note:29,notePosition:30,NOTE_TEXT:31,direction:32,acc_title:33,acc_title_value:34,acc_descr:35,acc_descr_value:36,acc_descr_multiline_value:37,CLICK:38,STRING:39,HREF:40,classDef:41,CLASSDEF_ID:42,CLASSDEF_STYLEOPTS:43,DEFAULT:44,style:45,STYLE_IDS:46,STYLEDEF_STYLEOPTS:47,class:48,CLASSENTITY_IDS:49,STYLECLASS:50,direction_tb:51,direction_bt:52,direction_rl:53,direction_lr:54,eol:55,";":56,EDGE_STATE:57,STYLE_SEPARATOR:58,left_of:59,right_of:60,$accept:0,$end:1},terminals_:{2:"error",4:"SPACE",5:"NL",6:"SD",14:"DESCR",15:"-->",16:"HIDE_EMPTY",17:"scale",18:"WIDTH",19:"COMPOSIT_STATE",20:"STRUCT_START",21:"STRUCT_STOP",22:"STATE_DESCR",23:"AS",24:"ID",25:"FORK",26:"JOIN",27:"CHOICE",28:"CONCURRENT",29:"note",31:"NOTE_TEXT",33:"acc_title",34:"acc_title_value",35:"acc_descr",36:"acc_descr_value",37:"acc_descr_multiline_value",38:"CLICK",39:"STRING",40:"HREF",41:"classDef",42:"CLASSDEF_ID",43:"CLASSDEF_STYLEOPTS",44:"DEFAULT",45:"style",46:"STYLE_IDS",47:"STYLEDEF_STYLEOPTS",48:"class",49:"CLASSENTITY_IDS",50:"STYLECLASS",51:"direction_tb",52:"direction_bt",53:"direction_rl",54:"direction_lr",56:";",57:"EDGE_STATE",58:"STYLE_SEPARATOR",59:"left_of",60:"right_of"},productions_:[0,[3,2],[3,2],[3,2],[7,0],[7,2],[8,2],[8,1],[8,1],[9,1],[9,1],[9,1],[9,1],[9,2],[9,3],[9,4],[9,1],[9,2],[9,1],[9,4],[9,3],[9,6],[9,1],[9,1],[9,1],[9,1],[9,4],[9,4],[9,1],[9,2],[9,2],[9,1],[9,5],[9,5],[10,3],[10,3],[11,3],[12,3],[32,1],[32,1],[32,1],[32,1],[55,1],[55,1],[13,1],[13,1],[13,3],[13,3],[30,1],[30,1]],performAction:e(function(d,k,l,x,N,o,ft){var f=o.length-1;switch(N){case 3:return x.setRootDoc(o[f]),o[f];break;case 4:this.$=[];break;case 5:if(o[f]!="nl")o[f-1].push(o[f]),this.$=o[f-1];break;case 6:case 7:this.$=o[f];break;case 8:this.$="nl";break;case 12:this.$=o[f];break;case 13:let It=o[f-1];It.description=x.trimColon(o[f]),this.$=It;break;case 14:this.$={stmt:"relation",state1:o[f-2],state2:o[f]};break;case 15:let Nt=x.trimColon(o[f]);this.$={stmt:"relation",state1:o[f-3],state2:o[f-1],description:Nt};break;case 19:this.$={stmt:"state",id:o[f-3],type:"default",description:"",doc:o[f-1]};break;case 20:var it=o[f],at=o[f-2].trim();if(o[f].match(":")){var yt=o[f].split(":");it=yt[0],at=[at,yt[1]]}this.$={stmt:"state",id:it,type:"default",description:at};break;case 21:this.$={stmt:"state",id:o[f-3],type:"default",description:o[f-5],doc:o[f-1]};break;case 22:this.$={stmt:"state",id:o[f],type:"fork"};break;case 23:this.$={stmt:"state",id:o[f],type:"join"};break;case 24:this.$={stmt:"state",id:o[f],type:"choice"};break;case 25:this.$={stmt:"state",id:x.getDividerId(),type:"divider"};break;case 26:this.$={stmt:"state",id:o[f-1].trim(),note:{position:o[f-2].trim(),text:o[f].trim()}};break;case 29:this.$=o[f].trim(),x.setAccTitle(this.$);break;case 30:case 31:this.$=o[f].trim(),x.setAccDescription(this.$);break;case 32:this.$={stmt:"click",id:o[f-3],url:o[f-2],tooltip:o[f-1]};break;case 33:this.$={stmt:"click",id:o[f-3],url:o[f-1],tooltip:""};break;case 34:case 35:this.$={stmt:"classDef",id:o[f-1].trim(),classes:o[f].trim()};break;case 36:this.$={stmt:"style",id:o[f-1].trim(),styleClass:o[f].trim()};break;case 37:this.$={stmt:"applyClass",id:o[f-1].trim(),styleClass:o[f].trim()};break;case 38:x.setDirection("TB"),this.$={stmt:"dir",value:"TB"};break;case 39:x.setDirection("BT"),this.$={stmt:"dir",value:"BT"};break;case 40:x.setDirection("RL"),this.$={stmt:"dir",value:"RL"};break;case 41:x.setDirection("LR"),this.$={stmt:"dir",value:"LR"};break;case 44:case 45:this.$={stmt:"state",id:o[f].trim(),type:"default",description:""};break;case 46:this.$={stmt:"state",id:o[f-2].trim(),classes:[o[f].trim()],type:"default",description:""};break;case 47:this.$={stmt:"state",id:o[f-2].trim(),classes:[o[f].trim()],type:"default",description:""};break}},"anonymous"),table:[{3:1,4:a,5:h,6:n},{1:[3]},{3:5,4:a,5:h,6:n},{3:6,4:a,5:h,6:n},i([1,4,5,16,17,19,22,24,25,26,27,28,29,33,35,37,38,41,45,48,51,52,53,54,57],y,{7:7}),{1:[2,1]},{1:[2,2]},{1:[2,3],4:S,5:E,8:8,9:10,10:12,11:13,12:14,13:15,16:_,17:c,19:L,22:I,24:M,25:U,26:Q,27:P,28:T,29:z,32:25,33:O,35:st,37:K,38:rt,41:F,45:ot,48:vt,51:Dt,52:Ct,53:At,54:xt,57:ut},i(D,[2,5]),{9:39,10:12,11:13,12:14,13:15,16:_,17:c,19:L,22:I,24:M,25:U,26:Q,27:P,28:T,29:z,32:25,33:O,35:st,37:K,38:rt,41:F,45:ot,48:vt,51:Dt,52:Ct,53:At,54:xt,57:ut},i(D,[2,7]),i(D,[2,8]),i(D,[2,9]),i(D,[2,10]),i(D,[2,11]),i(D,[2,12],{14:[1,40],15:[1,41]}),i(D,[2,16]),{18:[1,42]},i(D,[2,18],{20:[1,43]}),{23:[1,44]},i(D,[2,22]),i(D,[2,23]),i(D,[2,24]),i(D,[2,25]),{30:45,31:[1,46],59:[1,47],60:[1,48]},i(D,[2,28]),{34:[1,49]},{36:[1,50]},i(D,[2,31]),{13:51,24:M,57:ut},{42:[1,52],44:[1,53]},{46:[1,54]},{49:[1,55]},i(Lt,[2,44],{58:[1,56]}),i(Lt,[2,45],{58:[1,57]}),i(D,[2,38]),i(D,[2,39]),i(D,[2,40]),i(D,[2,41]),i(D,[2,6]),i(D,[2,13]),{13:58,24:M,57:ut},i(D,[2,17]),i(Jt,y,{7:59}),{24:[1,60]},{24:[1,61]},{23:[1,62]},{24:[2,48]},{24:[2,49]},i(D,[2,29]),i(D,[2,30]),{39:[1,63],40:[1,64]},{43:[1,65]},{43:[1,66]},{47:[1,67]},{50:[1,68]},{24:[1,69]},{24:[1,70]},i(D,[2,14],{14:[1,71]}),{4:S,5:E,8:8,9:10,10:12,11:13,12:14,13:15,16:_,17:c,19:L,21:[1,72],22:I,24:M,25:U,26:Q,27:P,28:T,29:z,32:25,33:O,35:st,37:K,38:rt,41:F,45:ot,48:vt,51:Dt,52:Ct,53:At,54:xt,57:ut},i(D,[2,20],{20:[1,73]}),{31:[1,74]},{24:[1,75]},{39:[1,76]},{39:[1,77]},i(D,[2,34]),i(D,[2,35]),i(D,[2,36]),i(D,[2,37]),i(Lt,[2,46]),i(Lt,[2,47]),i(D,[2,15]),i(D,[2,19]),i(Jt,y,{7:78}),i(D,[2,26]),i(D,[2,27]),{5:[1,79]},{5:[1,80]},{4:S,5:E,8:8,9:10,10:12,11:13,12:14,13:15,16:_,17:c,19:L,21:[1,81],22:I,24:M,25:U,26:Q,27:P,28:T,29:z,32:25,33:O,35:st,37:K,38:rt,41:F,45:ot,48:vt,51:Dt,52:Ct,53:At,54:xt,57:ut},i(D,[2,32]),i(D,[2,33]),i(D,[2,21])],defaultActions:{5:[2,1],6:[2,2],47:[2,48],48:[2,49]},parseError:e(function(d,k){if(k.recoverable)this.trace(d);else{var l=Error(d);throw l.hash=k,l}},"parseError"),parse:e(function(d){var k=this,l=[0],x=[],N=[null],o=[],ft=this.table,f="",it=0,at=0,yt=0,It=2,Nt=1,ke=o.slice.call(arguments,1),R=Object.create(this.lexer),ht={yy:{}};for(var Gt in this.yy)if(Object.prototype.hasOwnProperty.call(this.yy,Gt))ht.yy[Gt]=this.yy[Gt];if(R.setInput(d,ht.yy),ht.yy.lexer=R,ht.yy.parser=this,typeof R.yylloc>"u")R.yylloc={};var Yt=R.yylloc;o.push(Yt);var Te=R.options&&R.options.ranges;if(typeof ht.yy.parseError==="function")this.parseError=ht.yy.parseError;else this.parseError=Object.getPrototypeOf(this).parseError;function Ee(et){l.length=l.length-2*et,N.length=N.length-et,o.length=o.length-et}e(Ee,"popStack");function qt(){var et=x.pop()||R.lex()||Nt;if(typeof et!=="number"){if(et instanceof Array)x=et,et=x.pop();et=k.symbols_[et]||et}return et}e(qt,"lex");var B,Vt,dt,Z,ss,Mt,pt={},Ot,nt,Qt,Rt;while(!0){if(dt=l[l.length-1],this.defaultActions[dt])Z=this.defaultActions[dt];else{if(B===null||typeof B>"u")B=qt();Z=ft[dt]&&ft[dt][B]}if(typeof Z>"u"||!Z.length||!Z[0]){var Wt="";Rt=[];for(Ot in ft[dt])if(this.terminals_[Ot]&&Ot>It)Rt.push("'"+this.terminals_[Ot]+"'");if(R.showPosition)Wt="Parse error on line "+(it+1)+`:
`+R.showPosition()+`
Expecting `+Rt.join(", ")+", got '"+(this.terminals_[B]||B)+"'";else Wt="Parse error on line "+(it+1)+": Unexpected "+(B==Nt?"end of input":"'"+(this.terminals_[B]||B)+"'");this.parseError(Wt,{text:R.match,token:this.terminals_[B]||B,line:R.yylineno,loc:Yt,expected:Rt})}if(Z[0]instanceof Array&&Z.length>1)throw Error("Parse Error: multiple actions possible at state: "+dt+", token: "+B);switch(Z[0]){case 1:if(l.push(B),N.push(R.yytext),o.push(R.yylloc),l.push(Z[1]),B=null,!Vt){if(at=R.yyleng,f=R.yytext,it=R.yylineno,Yt=R.yylloc,yt>0)yt--}else B=Vt,Vt=null;break;case 2:if(nt=this.productions_[Z[1]][1],pt.$=N[N.length-nt],pt._$={first_line:o[o.length-(nt||1)].first_line,last_line:o[o.length-1].last_line,first_column:o[o.length-(nt||1)].first_column,last_column:o[o.length-1].last_column},Te)pt._$.range=[o[o.length-(nt||1)].range[0],o[o.length-1].range[1]];if(Mt=this.performAction.apply(pt,[f,at,it,ht.yy,Z[1],N,o].concat(ke)),typeof Mt<"u")return Mt;if(nt)l=l.slice(0,-1*nt*2),N=N.slice(0,-1*nt),o=o.slice(0,-1*nt);l.push(this.productions_[Z[1]][0]),N.push(pt.$),o.push(pt._$),Qt=ft[l[l.length-2]][l[l.length-1]],l.push(Qt);break;case 3:return!0}}return!0},"parse")},be=function(){var lt={EOF:1,parseError:e(function(k,l){if(this.yy.parser)this.yy.parser.parseError(k,l);else throw Error(k)},"parseError"),setInput:e(function(d,k){if(this.yy=k||this.yy||{},this._input=d,this._more=this._backtrack=this.done=!1,this.yylineno=this.yyleng=0,this.yytext=this.matched=this.match="",this.conditionStack=["INITIAL"],this.yylloc={first_line:1,first_column:0,last_line:1,last_column:0},this.options.ranges)this.yylloc.range=[0,0];return this.offset=0,this},"setInput"),input:e(function(){var d=this._input[0];this.yytext+=d,this.yyleng++,this.offset++,this.match+=d,this.matched+=d;var k=d.match(/(?:\r\n?|\n).*/g);if(k)this.yylineno++,this.yylloc.last_line++;else this.yylloc.last_column++;if(this.options.ranges)this.yylloc.range[1]++;return this._input=this._input.slice(1),d},"input"),unput:e(function(d){var k=d.length,l=d.split(/(?:\r\n?|\n)/g);this._input=d+this._input,this.yytext=this.yytext.substr(0,this.yytext.length-k),this.offset-=k;var x=this.match.split(/(?:\r\n?|\n)/g);if(this.match=this.match.substr(0,this.match.length-1),this.matched=this.matched.substr(0,this.matched.length-1),l.length-1)this.yylineno-=l.length-1;var N=this.yylloc.range;if(this.yylloc={first_line:this.yylloc.first_line,last_line:this.yylineno+1,first_column:this.yylloc.first_column,last_column:l?(l.length===x.length?this.yylloc.first_column:0)+x[x.length-l.length].length-l[0].length:this.yylloc.first_column-k},this.options.ranges)this.yylloc.range=[N[0],N[0]+this.yyleng-k];return this.yyleng=this.yytext.length,this},"unput"),more:e(function(){return this._more=!0,this},"more"),reject:e(function(){if(this.options.backtrack_lexer)this._backtrack=!0;else return this.parseError("Lexical error on line "+(this.yylineno+1)+`. You can only invoke reject() in the lexer when the lexer is of the backtracking persuasion (options.backtrack_lexer = true).
`+this.showPosition(),{text:"",token:null,line:this.yylineno});return this},"reject"),less:e(function(d){this.unput(this.match.slice(d))},"less"),pastInput:e(function(){var d=this.matched.substr(0,this.matched.length-this.match.length);return(d.length>20?"...":"")+d.substr(-20).replace(/\n/g,"")},"pastInput"),upcomingInput:e(function(){var d=this.match;if(d.length<20)d+=this._input.substr(0,20-d.length);return(d.substr(0,20)+(d.length>20?"...":"")).replace(/\n/g,"")},"upcomingInput"),showPosition:e(function(){var d=this.pastInput(),k=Array(d.length+1).join("-");return d+this.upcomingInput()+`
`+k+"^"},"showPosition"),test_match:e(function(d,k){var l,x,N;if(this.options.backtrack_lexer){if(N={yylineno:this.yylineno,yylloc:{first_line:this.yylloc.first_line,last_line:this.last_line,first_column:this.yylloc.first_column,last_column:this.yylloc.last_column},yytext:this.yytext,match:this.match,matches:this.matches,matched:this.matched,yyleng:this.yyleng,offset:this.offset,_more:this._more,_input:this._input,yy:this.yy,conditionStack:this.conditionStack.slice(0),done:this.done},this.options.ranges)N.yylloc.range=this.yylloc.range.slice(0)}if(x=d[0].match(/(?:\r\n?|\n).*/g),x)this.yylineno+=x.length;if(this.yylloc={first_line:this.yylloc.last_line,last_line:this.yylineno+1,first_column:this.yylloc.last_column,last_column:x?x[x.length-1].length-x[x.length-1].match(/\r?\n?/)[0].length:this.yylloc.last_column+d[0].length},this.yytext+=d[0],this.match+=d[0],this.matches=d,this.yyleng=this.yytext.length,this.options.ranges)this.yylloc.range=[this.offset,this.offset+=this.yyleng];if(this._more=!1,this._backtrack=!1,this._input=this._input.slice(d[0].length),this.matched+=d[0],l=this.performAction.call(this,this.yy,this,k,this.conditionStack[this.conditionStack.length-1]),this.done&&this._input)this.done=!1;if(l)return l;else if(this._backtrack){for(var o in N)this[o]=N[o];return!1}return!1},"test_match"),next:e(function(){if(this.done)return this.EOF;if(!this._input)this.done=!0;var d,k,l,x;if(!this._more)this.yytext="",this.match="";var N=this._currentRules();for(var o=0;o<N.length;o++)if(l=this._input.match(this.rules[N[o]]),l&&(!k||l[0].length>k[0].length)){if(k=l,x=o,this.options.backtrack_lexer)if(d=this.test_match(l,N[o]),d!==!1)return d;else if(this._backtrack){k=!1;continue}else return!1;else if(!this.options.flex)break}if(k){if(d=this.test_match(k,N[x]),d!==!1)return d;return!1}if(this._input==="")return this.EOF;else return this.parseError("Lexical error on line "+(this.yylineno+1)+`. Unrecognized text.
`+this.showPosition(),{text:"",token:null,line:this.yylineno})},"next"),lex:e(function(){var k=this.next();if(k)return k;else return this.lex()},"lex"),begin:e(function(k){this.conditionStack.push(k)},"begin"),popState:e(function(){var k=this.conditionStack.length-1;if(k>0)return this.conditionStack.pop();else return this.conditionStack[0]},"popState"),_currentRules:e(function(){if(this.conditionStack.length&&this.conditionStack[this.conditionStack.length-1])return this.conditions[this.conditionStack[this.conditionStack.length-1]].rules;else return this.conditions.INITIAL.rules},"_currentRules"),topState:e(function(k){if(k=this.conditionStack.length-1-Math.abs(k||0),k>=0)return this.conditionStack[k];else return"INITIAL"},"topState"),pushState:e(function(k){this.begin(k)},"pushState"),stateStackSize:e(function(){return this.conditionStack.length},"stateStackSize"),options:{"case-insensitive":!0},performAction:e(function(k,l,x,N){function o(){let f=l.yytext.indexOf("%%");if(f===0)return!1;if(f>0){let it=l.yytext.slice(0,f),at=l.yytext.slice(f);if(at)k.lexer.unput(at);l.yytext=it}return!0}e(o,"processId");var ft=N;switch(x){case 0:return 38;case 1:return 40;case 2:return 39;case 3:return 44;case 4:return 51;case 5:return 52;case 6:return 53;case 7:return 54;case 8:return 5;case 9:break;case 10:break;case 11:break;case 12:break;case 13:return this.pushState("SCALE"),17;break;case 14:return 18;case 15:this.popState();break;case 16:return this.begin("acc_title"),33;break;case 17:return this.popState(),"acc_title_value";break;case 18:return this.begin("acc_descr"),35;break;case 19:return this.popState(),"acc_descr_value";break;case 20:this.begin("acc_descr_multiline");break;case 21:this.popState();break;case 22:return"acc_descr_multiline_value";case 23:return this.pushState("CLASSDEF"),41;break;case 24:return this.popState(),this.pushState("CLASSDEFID"),"DEFAULT_CLASSDEF_ID";break;case 25:return this.popState(),this.pushState("CLASSDEFID"),42;break;case 26:return this.popState(),43;break;case 27:return this.pushState("CLASS"),48;break;case 28:return this.popState(),this.pushState("CLASS_STYLE"),49;break;case 29:return this.popState(),50;break;case 30:return this.pushState("STYLE"),45;break;case 31:return this.popState(),this.pushState("STYLEDEF_STYLES"),46;break;case 32:return this.popState(),47;break;case 33:return this.pushState("SCALE"),17;break;case 34:return 18;case 35:this.popState();break;case 36:this.pushState("STATE");break;case 37:return this.popState(),l.yytext=l.yytext.slice(0,-8).trim(),25;break;case 38:return this.popState(),l.yytext=l.yytext.slice(0,-8).trim(),26;break;case 39:return this.popState(),l.yytext=l.yytext.slice(0,-10).trim(),27;break;case 40:return this.popState(),l.yytext=l.yytext.slice(0,-8).trim(),25;break;case 41:return this.popState(),l.yytext=l.yytext.slice(0,-8).trim(),26;break;case 42:return this.popState(),l.yytext=l.yytext.slice(0,-10).trim(),27;break;case 43:return 51;case 44:return 52;case 45:return 53;case 46:return 54;case 47:this.pushState("STATE_STRING");break;case 48:return this.pushState("STATE_ID"),"AS";break;case 49:if(!o())return;return this.popState(),"ID";break;case 50:this.popState();break;case 51:return"STATE_DESCR";case 52:throw Error('Error: State name must be a single word. Found: "'+l.yytext.trim()+'"');case 53:return 19;case 54:this.popState();break;case 55:return this.popState(),this.pushState("struct"),20;break;case 56:return this.popState(),21;break;case 57:break;case 58:return this.begin("NOTE"),29;break;case 59:return this.popState(),this.pushState("NOTE_ID"),59;break;case 60:return this.popState(),this.pushState("NOTE_ID"),60;break;case 61:this.popState(),this.pushState("FLOATING_NOTE");break;case 62:return this.popState(),this.pushState("FLOATING_NOTE_ID"),"AS";break;case 63:break;case 64:return"NOTE_TEXT";case 65:if(!o())return;return this.popState(),"ID";break;case 66:if(!o())return;return this.popState(),this.pushState("NOTE_TEXT"),24;break;case 67:return this.popState(),l.yytext=l.yytext.substr(2).trim(),31;break;case 68:return this.popState(),l.yytext=l.yytext.slice(0,-8).trim(),31;break;case 69:return 6;case 70:return 6;case 71:return 16;case 72:return 57;case 73:if(!o())return;return 24;case 74:return l.yytext=l.yytext.trim(),14;break;case 75:return 15;case 76:return 28;case 77:return 58;case 78:return 5;case 79:return"INVALID"}},"anonymous"),rules:[/^(?:click\b)/i,/^(?:href\b)/i,/^(?:"[^"]*")/i,/^(?:default\b)/i,/^(?:.*direction\s+TB[^\n]*)/i,/^(?:.*direction\s+BT[^\n]*)/i,/^(?:.*direction\s+RL[^\n]*)/i,/^(?:.*direction\s+LR[^\n]*)/i,/^(?:[\n]+)/i,/^(?:[\s]+)/i,/^(?:((?!\n)\s)+)/i,/^(?:#[^\n]*)/i,/^(?:%%(?!\{)[^\n]*)/i,/^(?:scale\s+)/i,/^(?:\d+)/i,/^(?:\s+width\b)/i,/^(?:accTitle\s*:\s*)/i,/^(?:(?!\n||)*[^\n]*)/i,/^(?:accDescr\s*:\s*)/i,/^(?:(?!\n||)*[^\n]*)/i,/^(?:accDescr\s*\{\s*)/i,/^(?:[\}])/i,/^(?:[^\}]*)/i,/^(?:classDef\s+)/i,/^(?:DEFAULT\s+)/i,/^(?:\w+\s+)/i,/^(?:[^\n]*)/i,/^(?:class\s+)/i,/^(?:(\w+)+((,\s*\w+)*))/i,/^(?:[^\n]*)/i,/^(?:style\s+)/i,/^(?:[\w,]+\s+)/i,/^(?:[^\n]*)/i,/^(?:scale\s+)/i,/^(?:\d+)/i,/^(?:\s+width\b)/i,/^(?:state\s+)/i,/^(?:.*<<fork>>)/i,/^(?:.*<<join>>)/i,/^(?:.*<<choice>>)/i,/^(?:.*\[\[fork\]\])/i,/^(?:.*\[\[join\]\])/i,/^(?:.*\[\[choice\]\])/i,/^(?:.*direction\s+TB[^\n]*)/i,/^(?:.*direction\s+BT[^\n]*)/i,/^(?:.*direction\s+RL[^\n]*)/i,/^(?:.*direction\s+LR[^\n]*)/i,/^(?:["])/i,/^(?:\s*as\s+)/i,/^(?:[^\n\{]*)/i,/^(?:["])/i,/^(?:[^"]*)/i,/^(?:\w+\s+\w+.*?\{)/i,/^(?:[^\n\s\{]+)/i,/^(?:\n)/i,/^(?:\{)/i,/^(?:\})/i,/^(?:[\n])/i,/^(?:note\s+)/i,/^(?:left of\b)/i,/^(?:right of\b)/i,/^(?:")/i,/^(?:\s*as\s*)/i,/^(?:["])/i,/^(?:[^"]*)/i,/^(?:[^\n]*)/i,/^(?:\s*[^:\n\s\-]+)/i,/^(?:\s*:[^:\n;]+)/i,/^(?:[\s\S]*?\n\s*end note\b)/i,/^(?:stateDiagram\s+)/i,/^(?:stateDiagram-v2\s+)/i,/^(?:hide empty description\b)/i,/^(?:\[\*\])/i,/^(?:[^:\n\s\-\{]+)/i,/^(?:\s*:(?:[^:\n;]|:[^:\n;])+)/i,/^(?:-->)/i,/^(?:--)/i,/^(?::::)/i,/^(?:$)/i,/^(?:.)/i],conditions:{LINE:{rules:[10,11,12],inclusive:!1},struct:{rules:[10,11,12,23,27,30,36,43,44,45,46,56,57,58,72,73,74,75,76,77],inclusive:!1},FLOATING_NOTE_ID:{rules:[65],inclusive:!1},FLOATING_NOTE:{rules:[62,63,64],inclusive:!1},NOTE_TEXT:{rules:[67,68],inclusive:!1},NOTE_ID:{rules:[66],inclusive:!1},NOTE:{rules:[59,60,61],inclusive:!1},STYLEDEF_STYLEOPTS:{rules:[],inclusive:!1},STYLEDEF_STYLES:{rules:[32],inclusive:!1},STYLE_IDS:{rules:[],inclusive:!1},STYLE:{rules:[31],inclusive:!1},CLASS_STYLE:{rules:[29],inclusive:!1},CLASS:{rules:[28],inclusive:!1},CLASSDEFID:{rules:[26],inclusive:!1},CLASSDEF:{rules:[24,25],inclusive:!1},acc_descr_multiline:{rules:[21,22],inclusive:!1},acc_descr:{rules:[19],inclusive:!1},acc_title:{rules:[17],inclusive:!1},SCALE:{rules:[14,15,34,35],inclusive:!1},ALIAS:{rules:[],inclusive:!1},STATE_ID:{rules:[49],inclusive:!1},STATE_STRING:{rules:[50,51],inclusive:!1},FORK_STATE:{rules:[],inclusive:!1},STATE:{rules:[10,11,12,37,38,39,40,41,42,47,48,52,53,54,55],inclusive:!1},ID:{rules:[10,11,12],inclusive:!1},INITIAL:{rules:[0,1,2,3,4,5,6,7,8,9,11,12,13,16,18,20,23,27,30,33,36,55,58,69,70,71,72,73,74,75,77,78,79],inclusive:!0}}};return lt}();Bt.lexer=be;function wt(){this.yy={}}return e(wt,"Parser"),wt.prototype=Bt,Bt.Parser=wt,new wt}();Ht.parser=Ht;var _e=Ht,ve="TB",ae="TB",Zt="dir",gt="state",St="root",zt="relation",De="classDef",Ce="style",Ae="applyClass",Tt="default",ne="divider",oe="fill:none",le="fill: #333",ce="c",he="markdown",de="normal",jt="rect",Ut="rectWithTitle",xe="stateStart",Le="stateEnd",Kt="divider",te="roundedWithTitle",we="note",Ie="noteGroup",_t="statediagram",Ne="state",Oe=`${_t}-${Ne}`,ue="transition",$e="note",Fe="note-edge",Pe=`${ue} ${Fe}`,Be=`${_t}-${$e}`,Ge="cluster",Ve=`${_t}-${Ge}`,Me="cluster-alt",We=`${_t}-${Me}`,fe="parent",pe="note",je="state",Xt="----",Ue=`${Xt}${pe}`,ee=`${Xt}${fe}`,Ft=new Map,Et=new Map,ct=0,Se=0,mt=new Map,He=e((i,a,h,n)=>{if(i===Kt&&h?.id!==void 0&&mt.has(h.id)){let E=mt.get(h.id);return mt.set(a,E),E}let y=Se++,S=n?void 0:y;return mt.set(a,S),S},"colorSlotFor");function Pt(i="",a=0,h="",n=Xt){let y=h!==null&&h.length>0?`${n}${h}`:"";return`${je}-${i}${y}-${a}`}e(Pt,"stateDomId");var ze=e((i,a,h,n,y,S,E,_)=>{t.trace("items",a),a.forEach((c)=>{switch(c.stmt){case gt:kt(i,c,h,n,y,S,E,_);break;case Tt:kt(i,c,h,n,y,S,E,_);break;case zt:{kt(i,c.state1,h,n,y,S,E,_),kt(i,c.state2,h,n,y,S,E,_);let L=E==="neo",I={id:"edge"+ct,start:c.state1.id,end:c.state2.id,arrowhead:"normal",arrowTypeEnd:L?"arrow_barb_neo":"arrow_barb",style:oe,labelStyle:"",label:u.sanitizeText(c.description??"",r()),arrowheadStyle:le,labelpos:ce,labelType:he,thickness:de,classes:ue,look:E};y.push(I),ct++}break}})},"setupDoc"),se=e((i,a=ae)=>{let h=a;if(i.doc){for(let n of i.doc)if(n.stmt==="dir")h=n.value}return h},"getDir");function bt(i,a,h){if(!a.id||a.id==="</join></fork>"||a.id==="</choice>")return;if(a.cssClasses){if(!Array.isArray(a.cssCompiledStyles))a.cssCompiledStyles=[];a.cssClasses.split(" ").forEach((y)=>{let S=h.get(y);if(S)a.cssCompiledStyles=[...a.cssCompiledStyles??[],...S.styles]})}let n=Et.get(a.id);if(n)Object.assign(n,a);else Et.set(a.id,a),i.push(a)}e(bt,"insertOrUpdateNode");function ge(i){return i?.classes?.join(" ")??""}e(ge,"getClassesFromDbInfo");function ye(i){return i?.styles??[]}e(ye,"getStylesFromDbInfo");var kt=e((i,a,h,n,y,S,E,_)=>{let c=a.id,L=h.get(c),I=ge(L),M=ye(L),U=r(),Q=I.trim()!==""||M.length>0;if(t.info("dataFetcher parsedItem",a,L,M),c!=="root"){let P=jt;if(a.start===!0)P=xe;else if(a.start===!1)P=Le;if(a.type!==Tt)P=a.type;if(!Ft.get(c))Ft.set(c,{id:c,shape:P,description:u.sanitizeText(c,U),cssClasses:`${I} ${Oe}`,cssStyles:M});let T=Ft.get(c);if(a.description){if(Array.isArray(T.description))T.shape=Ut,T.description.push(a.description);else if(T.description?.length&&T.description.length>0)if(T.shape=Ut,T.description===c)T.description=[a.description];else T.description=[T.description,a.description];else T.shape=jt,T.description=a.description;T.description=u.sanitizeTextOrArray(T.description,U)}if(T.description?.length===1&&T.shape===Ut)if(T.type==="group")T.shape=te;else T.shape=jt;if(!T.type&&a.doc)t.info("Setting cluster for XCX",c,se(a)),T.type="group",T.isGroup=!0,T.dir=se(a),T.shape=a.type===ne?Kt:te,T.colorIndex=He(T.shape,c,i,Q),T.cssClasses=`${T.cssClasses} ${Ve} ${S?We:""}`;let z={labelStyle:"",shape:T.shape,label:T.description,cssClasses:T.cssClasses,cssCompiledStyles:[],cssStyles:T.cssStyles,id:c,dir:T.dir,domId:Pt(c,ct),type:T.type,isGroup:T.type==="group",colorIndex:T.colorIndex,padding:8,rx:10,ry:10,look:E,labelType:"markdown"};if(z.shape===Kt)z.label="";if(i&&i.id!=="root"&&!tt(c,i.id,(O)=>Et.get(O)?.parentId))t.trace("Setting node ",c," to be child of its parent ",i.id),z.parentId=i.id;if(z.centerLabel=!0,a.note){let O={labelStyle:"",shape:we,label:a.note.text,labelType:"markdown",cssClasses:Be,cssStyles:[],cssCompiledStyles:[],id:c+Ue+"-"+ct,domId:Pt(c,ct,pe),type:"node",isGroup:!1,padding:U.flowchart?.padding,look:E,position:a.note.position},st=c+ee,K={labelStyle:"",shape:Ie,label:a.note.text,cssClasses:T.cssClasses,cssStyles:[],id:c+ee,domId:Pt(c,ct,fe),type:"group",isGroup:!0,padding:16,look:E,position:a.note.position};if(ct++,K.id=st,bt(n,K,_),!tt(O.id,st,(ot)=>Et.get(ot)?.parentId))O.parentId=st;bt(n,O,_),bt(n,z,_);let rt=c,F=O.id;if(a.note.position==="left of")rt=O.id,F=c;y.push({id:rt+"-"+F,start:rt,end:F,arrowhead:"none",arrowTypeEnd:"",style:oe,labelStyle:"",classes:Pe,pattern:"dashed",arrowheadStyle:le,labelpos:ce,labelType:he,thickness:de,look:E})}else bt(n,z,_)}if(a.doc)t.trace("Adding nodes children "),ze(a,a.doc,h,n,y,!S,E,_)},"dataFetcher"),Ke=e(()=>{Ft.clear(),Et.clear(),ct=0,Se=0,mt.clear()},"reset"),me=e((i,a=ae)=>{if(!i.doc)return a;let h=a;for(let n of i.doc)if(n.stmt==="dir")h=n.value;return h},"getDir"),Xe=e(function(i,a){return a.db.getClasses()},"getClasses"),Je=e(async function(i,a,h,n){t.info("REF0:"),t.info("Drawing state diagram (v2)",a);let{securityLevel:y,state:S,layout:E}=r();n.db.extract(n.db.getRootDocV2());let _=n.db.getData(),c=Y(a,y);if(_.type=n.type,_.layoutAlgorithm=J(E),_.nodeSpacing=S?.nodeSpacing||50,_.rankSpacing=S?.rankSpacing||50,r().look==="neo")_.markers=["barbNeo"];else _.markers=["barb"];_.diagramId=a,await X(_,c);let I=8;try{(typeof n.db.getLinks==="function"?n.db.getLinks():new Map).forEach((U,Q)=>{let P=typeof Q==="string"?Q:typeof Q?.id==="string"?Q.id:"",T=_.nodes.find((F)=>F.id===P);if(!P){t.warn("⚠️ Invalid or missing stateId from key:",JSON.stringify(Q));return}let z=c.node()?.querySelectorAll("g.node, g.rough-node"),O;if(z?.forEach((F)=>{let ot=F.textContent?.trim();if(F.id===T?.domId||ot===P)O=F}),!O){t.warn("⚠️ Could not find node matching text:",P);return}let st=O.parentNode;if(!st){t.warn("⚠️ Node has no parent, cannot wrap:",P);return}let K=document.createElementNS("http://www.w3.org/2000/svg","a"),rt=U.url.replace(/^"+|"+$/g,"");if(K.setAttributeNS("http://www.w3.org/1999/xlink","xlink:href",rt),K.setAttribute("target","_blank"),U.tooltip){let F=U.tooltip.replace(/^"+|"+$/g,"");K.setAttribute("title",F),O.setAttribute("title",F)}st.replaceChild(K,O),K.appendChild(O),t.info("\uD83D\uDD17 Wrapped node in <a> tag for:",P,U.url)})}catch(M){t.error("❌ Error injecting clickable links:",M)}C.insertTitle(c,"statediagramTitleText",S?.titleTopMargin??25,n.db.getDiagramTitle()),j(c,I,_t,S?.useMaxWidth??!0)},"draw"),qe={getClasses:Xe,draw:Je,getDir:me},V={START_NODE:"[*]",START_TYPE:"start",END_NODE:"[*]",END_TYPE:"end",COLOR_KEYWORD:"color",FILL_KEYWORD:"fill",BG_FILL:"bgFill",STYLECLASS_SEP:","},re=e(()=>new Map,"newClassesList"),ie=e(()=>({relations:[],states:new Map,documents:{}}),"newDoc"),$t=e((i)=>JSON.parse(JSON.stringify(i)),"clone"),Qe=class{constructor(i){this.version=i,this.nodes=[],this.edges=[],this.rootDoc=[],this.classes=re(),this.documents={root:ie()},this.currentDocument=this.documents.root,this.startEndCount=0,this.dividerCnt=0,this.links=new Map,this.funs=[],this.getAccTitle=A,this.setAccTitle=g,this.getAccDescription=v,this.setAccDescription=m,this.setDiagramTitle=w,this.getDiagramTitle=b,this.clear(),this.setRootDoc=this.setRootDoc.bind(this),this.getDividerId=this.getDividerId.bind(this),this.setDirection=this.setDirection.bind(this),this.trimColon=this.trimColon.bind(this),this.bindFunctions=this.bindFunctions.bind(this)}static{e(this,"StateDB")}static{this.relationType={AGGREGATION:0,EXTENSION:1,COMPOSITION:2,DEPENDENCY:3}}extract(i){this.clear(!0);for(let n of Array.isArray(i)?i:i.doc)switch(n.stmt){case gt:this.addState(n.id.trim(),n.type,n.doc,n.description,n.note);break;case zt:this.addRelation(n.state1,n.state2,n.description);break;case De:this.addStyleClass(n.id.trim(),n.classes);break;case Ce:this.handleStyleDef(n);break;case Ae:this.setCssClass(n.id.trim(),n.styleClass);break;case"click":this.addLink(n.id,n.url,n.tooltip);break}let a=this.getStates(),h=r();Ke(),kt(void 0,this.getRootDocV2(),a,this.nodes,this.edges,!0,h.look,this.classes);for(let n of this.nodes){if(!Array.isArray(n.label))continue;if(n.description=n.label.slice(1),n.isGroup&&n.description.length>0)throw Error(`Group nodes can only have label. Remove the additional description for node [${n.id}]`);n.label=n.label[0]}}handleStyleDef(i){let a=i.id.trim().split(","),h=i.styleClass.split(",");for(let n of a){let y=this.getState(n);if(!y){let S=n.trim();this.addState(S),y=this.getState(S)}if(y)y.styles=h.map((S)=>S.replace(/;/g,"")?.trim())}}setRootDoc(i){if(t.info("Setting root doc",i),this.rootDoc=i,this.version===1)this.extract(i);else this.extract(this.getRootDocV2())}docTranslator(i,a,h){if(a.stmt===zt){this.docTranslator(i,a.state1,!0),this.docTranslator(i,a.state2,!1);return}if(a.stmt===gt)if(a.id===V.START_NODE)a.id=i.id+(h?"_start":"_end"),a.start=h;else a.id=a.id.trim();if(a.stmt!==St&&a.stmt!==gt||!a.doc)return;let n=[],y=[];for(let S of a.doc)if(S.type===ne){let E=$t(S);E.doc=$t(y),n.push(E),y=[]}else y.push(S);if(n.length>0&&y.length>0){let S={stmt:gt,id:pi(),type:"divider",doc:$t(y)};n.push($t(S)),a.doc=n}a.doc.forEach((S)=>this.docTranslator(a,S,!0))}getRootDocV2(){return this.docTranslator({id:St,stmt:St},{id:St,stmt:St,doc:this.rootDoc},!0),{id:St,doc:this.rootDoc}}addState(i,a=Tt,h=void 0,n=void 0,y=void 0,S=void 0,E=void 0,_=void 0){let c=i?.trim();if(!this.currentDocument.states.has(c))t.info("Adding state ",c,n),this.currentDocument.states.set(c,{stmt:gt,id:c,descriptions:[],type:a,doc:h,note:y,classes:[],styles:[],textStyles:[]});else{let L=this.currentDocument.states.get(c);if(!L)throw Error(`State not found: ${c}`);if(!L.doc)L.doc=h;if(!L.type)L.type=a}if(n)t.info("Setting state description",c,n),(Array.isArray(n)?n:[n]).forEach((I)=>this.addDescription(c,I.trim()));if(y){let L=this.currentDocument.states.get(c);if(!L)throw Error(`State not found: ${c}`);L.note=y,L.note.text=u.sanitizeText(L.note.text,r())}if(S)t.info("Setting state classes",c,S),(Array.isArray(S)?S:[S]).forEach((I)=>this.setCssClass(c,I.trim()));if(E)t.info("Setting state styles",c,E),(Array.isArray(E)?E:[E]).forEach((I)=>this.setStyle(c,I.trim()));if(_)t.info("Setting state styles",c,E),(Array.isArray(_)?_:[_]).forEach((I)=>this.setTextStyle(c,I.trim()))}clear(i){if(this.nodes=[],this.edges=[],this.funs=[this.setupToolTips.bind(this)],this.documents={root:ie()},this.currentDocument=this.documents.root,this.startEndCount=0,this.classes=re(),!i)this.links=new Map,p()}getState(i){return this.currentDocument.states.get(i)}getStates(){return this.currentDocument.states}logDocuments(){t.info("Documents = ",this.documents)}getRelations(){return this.currentDocument.relations}addLink(i,a,h){this.links.set(i,{url:a,tooltip:h}),t.warn("Adding link",i,a,h)}getLinks(){return this.links}startIdIfNeeded(i=""){if(i===V.START_NODE)return this.startEndCount++,`${V.START_TYPE}${this.startEndCount}`;return i}startTypeIfNeeded(i="",a=Tt){return i===V.START_NODE?V.START_TYPE:a}endIdIfNeeded(i=""){if(i===V.END_NODE)return this.startEndCount++,`${V.END_TYPE}${this.startEndCount}`;return i}endTypeIfNeeded(i="",a=Tt){return i===V.END_NODE?V.END_TYPE:a}addRelationObjs(i,a,h=""){let n=this.startIdIfNeeded(i.id.trim()),y=this.startTypeIfNeeded(i.id.trim(),i.type),S=this.startIdIfNeeded(a.id.trim()),E=this.startTypeIfNeeded(a.id.trim(),a.type);this.addState(n,y,i.doc,i.description,i.note,i.classes,i.styles,i.textStyles),this.addState(S,E,a.doc,a.description,a.note,a.classes,a.styles,a.textStyles),this.currentDocument.relations.push({id1:n,id2:S,relationTitle:u.sanitizeText(h,r())})}addRelation(i,a,h){if(typeof i==="object"&&typeof a==="object")this.addRelationObjs(i,a,h);else if(typeof i==="string"&&typeof a==="string"){let n=this.startIdIfNeeded(i.trim()),y=this.startTypeIfNeeded(i),S=this.endIdIfNeeded(a.trim()),E=this.endTypeIfNeeded(a);this.addState(n,y),this.addState(S,E),this.currentDocument.relations.push({id1:n,id2:S,relationTitle:h?u.sanitizeText(h,r()):void 0})}}addDescription(i,a){let h=this.currentDocument.states.get(i),n=a.startsWith(":")?a.replace(":","").trim():a;h?.descriptions?.push(u.sanitizeText(n,r()))}cleanupLabel(i){return i.startsWith(":")?i.slice(2).trim():i.trim()}getDividerId(){return this.dividerCnt++,`divider-id-${this.dividerCnt}`}addStyleClass(i,a=""){if(!this.classes.has(i))this.classes.set(i,{id:i,styles:[],textStyles:[]});let h=this.classes.get(i);if(a&&h)a.split(V.STYLECLASS_SEP).forEach((n)=>{let y=n.replace(/([^;]*);/,"$1").trim();if(RegExp(V.COLOR_KEYWORD).exec(n)){let E=y.replace(V.FILL_KEYWORD,V.BG_FILL).replace(V.COLOR_KEYWORD,V.FILL_KEYWORD);h.textStyles.push(E)}h.styles.push(y)})}getClasses(){return this.classes}setupToolTips(i){let a=Ye();s(i).select("svg").selectAll("g.node, g.rough-node").on("mouseover",(y)=>{let S=s(y.currentTarget),E=S.attr("title");if(E===null)return;let _=y.currentTarget?.getBoundingClientRect();a.transition().duration(200).style("opacity",".9"),a.style("left",window.scrollX+_.left+(_.right-_.left)/2+"px").style("top",window.scrollY+_.bottom+"px"),a.html(W.sanitize(E)),S.classed("hover",!0)}).on("mouseout",(y)=>{a.transition().duration(500).style("opacity",0),s(y.currentTarget).classed("hover",!1)})}setCssClass(i,a){i.split(",").forEach((h)=>{let n=this.getState(h);if(!n){let y=h.trim();this.addState(y),n=this.getState(y)}n?.classes?.push(a)})}setStyle(i,a){this.getState(i)?.styles?.push(a)}setTextStyle(i,a){this.getState(i)?.textStyles?.push(a)}bindFunctions(i){this.funs.forEach((a)=>{a(i)})}getDirectionStatement(){return this.rootDoc.find((i)=>i.stmt===Zt)}getDirection(){return this.getDirectionStatement()?.value??ve}setDirection(i){let a=this.getDirectionStatement();if(a)a.value=i;else this.rootDoc.unshift({stmt:Zt,value:i})}trimColon(i){return i.startsWith(":")?i.slice(1).trim():i.trim()}getData(){let i=r();for(let a of this.nodes)if(a.wrappingWidth??=i.state?.wrappingWidth,!a.isGroup)a.minWidth??=i.state?.minNodeWidth;return{nodes:this.nodes,edges:this.edges,other:{},config:i,direction:me(this.getRootDocV2())}}getConfig(){return r().state}},Ze=e((i)=>{let{theme:a,bkgColorArray:h,borderColorArray:n}=i;if(!H(a,n))return"";let y=G(i.look),S=q(h),E="";for(let _=0;_<Re(n);_++){let c=n[_],L=S?`fill: ${h[_%h.length]};`:"",I=`[data-look="${y}"][data-color-id="color-${_}"]`;E+=`

    /* The title strip: \`rect.outer\` spans the whole composite and \`rect.inner\` covers
       the body, so what stays visible of \`outer\` is the band behind the label. */
    ${I}.statediagram-cluster rect.outer {
      stroke: ${c};
      ${L}
    }

    ${I}.statediagram-cluster rect.inner {
      stroke: ${c};
    }

    /* Concurrency regions. Siblings of one composite share a slot, so a divided composite
       reads as one thing split into parts rather than as several composites. */
    ${I}.statediagram-cluster rect.divider {
      stroke: ${c};
      ${L}
    }

    /* handDrawn draws the same container as roughjs shapes rather than plain rects, so it
       needs its own rules. \`roundedWithTitle\` and \`divider\` name those groups \`outer\`,
       \`inner\` and \`divider\` to match the classic branch, which is what lets these
       discriminate -- a bare \`.statediagram-cluster path\` rule reached the body as well and
       tinted the whole composite, losing \`compositeBackground\` and diverging from what
       classic and neo do.

       roughjs emits two paths per shape and marks them: the filled shape carries
       \`stroke="none"\` and the sketched outline carries \`fill="none"\`. Splitting on that is
       what keeps \`fill\` off the outline -- a rough outline is open squiggles, not a closed
       region, so filling it produces smears -- and keeps \`stroke\` off the fill shape, which
       would otherwise gain an edge it was drawn without. */
    ${I}.statediagram-cluster .outer path[stroke='none'] {
      ${L}
    }

    ${I}.statediagram-cluster .outer path[fill='none'] {
      stroke: ${c};
    }

    /* No \`.inner\` rule on purpose. The body shape is left entirely alone under handDrawn,
       where a rect's \`inner\` counterpart cannot be recoloured safely: roughjs draws a
       hachure fill as *stroked* lines, so its fill paths carry \`fill="none"\` exactly like
       the outline and no selector separates them. An \`.inner\` stroke rule therefore
       repainted the hatching of every alt composite in the palette colour instead of
       leaving it on \`altBackground\`. The container still reads as palette-coloured: the
       \`outer\` shape spans the whole composite, so its outline already frames the body. */

    /* Regions split the same way, which is why \`divider\` fills solid rather than taking
       roughjs's default hachure -- see the note on that call. Hatched, both of its paths
       carried \`fill="none"\` and these two rules degenerated: the tint matched nothing and
       the border rule repainted the hatching. */
    ${I}.statediagram-cluster .divider path[stroke='none'] {
      ${L}
    }

    ${I}.statediagram-cluster .divider path[fill='none'] {
      stroke: ${c};
    }
    `}return E},"genColor"),ts=e((i)=>`
${Ze(i)}
defs [id$="-barbEnd"] {
    fill: ${i.transitionColor};
    stroke: ${i.transitionColor};
  }
g.stateGroup text {
  fill: ${i.nodeBorder};
  stroke: none;
  font-size: 10px;
}
g.stateGroup text {
  fill: ${i.textColor};
  stroke: none;
  font-size: 10px;

}
g.stateGroup .state-title {
  font-weight: bolder;
  fill: ${i.stateLabelColor};
}

g.stateGroup rect {
  fill: ${i.mainBkg};
  stroke: ${i.nodeBorder};
}

g.stateGroup line {
  stroke: ${i.lineColor};
  stroke-width: ${i.strokeWidth||1};
}

.transition {
  stroke: ${i.transitionColor};
  stroke-width: ${i.strokeWidth||1};
  fill: none;
}

.stateGroup .composit {
  fill: ${i.background};
  border-bottom: 1px
}

.stateGroup .alt-composit {
  fill: #e0e0e0;
  border-bottom: 1px
}

.state-note {
  stroke: ${i.noteBorderColor};
  fill: ${i.noteBkgColor};

  text {
    fill: ${i.noteTextColor};
    stroke: none;
    font-size: 10px;
  }
}

.stateLabel .box {
  stroke: none;
  stroke-width: 0;
  fill: ${i.mainBkg};
  opacity: 0.5;
}

.edgeLabel .label rect {
  fill: ${i.labelBackgroundColor};
  opacity: 0.5;
}
.edgeLabel {
  background-color: ${i.edgeLabelBackground};
  p {
    background-color: ${i.edgeLabelBackground};
  }
  rect {
    opacity: 0.5;
    background-color: ${i.edgeLabelBackground};
    fill: ${i.edgeLabelBackground};
  }
  text-align: center;
}
.edgeLabel .label text {
  fill: ${i.transitionLabelColor||i.tertiaryTextColor};
}
.label div .edgeLabel {
  color: ${i.transitionLabelColor||i.tertiaryTextColor};
}

.stateLabel text {
  fill: ${i.stateLabelColor};
  font-size: 10px;
  font-weight: bold;
}

.node circle.state-start {
  fill: ${i.specialStateColor};
  stroke: ${i.specialStateColor};
}

.node .fork-join {
  fill: ${i.specialStateColor};
  stroke: ${i.specialStateColor};
}

.node circle.state-end {
  fill: ${i.innerEndBackground};
  stroke: ${i.background};
  stroke-width: 1.5
}
.end-state-inner {
  fill: ${i.compositeBackground||i.background};
  // stroke: ${i.background};
  stroke-width: 1.5
}

.node rect {
  fill: ${i.stateBkg||i.mainBkg};
  stroke: ${i.stateBorder||i.nodeBorder};
  stroke-width: ${i.strokeWidth||1}px;
}
.node polygon {
  fill: ${i.mainBkg};
  stroke: ${i.stateBorder||i.nodeBorder};;
  stroke-width: ${i.strokeWidth||1}px;
}
[id$="-barbEnd"] {
  fill: ${i.lineColor};
}

.statediagram-cluster rect {
  fill: ${i.compositeTitleBackground};
  stroke: ${i.stateBorder||i.nodeBorder};
  stroke-width: ${i.strokeWidth||1}px;
}

.cluster-label, .nodeLabel {
  color: ${i.stateLabelColor};
  // line-height: 1;
}

.statediagram-cluster rect.outer {
  rx: 5px;
  ry: 5px;
}
.statediagram-state .divider {
  stroke: ${i.stateBorder||i.nodeBorder};
}

.statediagram-state .title-state {
  rx: 5px;
  ry: 5px;
}
.statediagram-cluster.statediagram-cluster .inner {
  fill: ${i.compositeBackground||i.background};
}
.statediagram-cluster.statediagram-cluster-alt .inner {
  fill: ${i.altBackground?i.altBackground:"#efefef"};
}

.statediagram-cluster .inner {
  rx:0;
  ry:0;
}

.statediagram-state rect.basic {
  rx: 5px;
  ry: 5px;
}
.statediagram-state rect.divider {
  stroke-dasharray: 10,10;
  fill: ${i.altBackground?i.altBackground:"#efefef"};
}

.note-edge {
  stroke-dasharray: 5;
}

.statediagram-note rect {
  fill: ${i.noteBkgColor};
  stroke: ${i.noteBorderColor};
  stroke-width: 1px;
  rx: 0;
  ry: 0;
}
.statediagram-note rect {
  fill: ${i.noteBkgColor};
  stroke: ${i.noteBorderColor};
  stroke-width: 1px;
  rx: 0;
  ry: 0;
}

.statediagram-note text {
  fill: ${i.noteTextColor};
}

.statediagram-note .nodeLabel {
  color: ${i.noteTextColor};
}
.statediagram .edgeLabel {
  color: red; // ${i.noteTextColor};
}

[id$="-dependencyStart"], [id$="-dependencyEnd"] {
  fill: ${i.lineColor};
  stroke: ${i.lineColor};
  stroke-width: ${i.strokeWidth||1};
}

.statediagramTitleText {
  text-anchor: middle;
  font-size: 18px;
  fill: ${i.textColor};
}

[data-look="neo"].statediagram-cluster rect {
  fill: ${i.mainBkg};
  stroke: ${i.useGradient?"url("+i.svgId+"-gradient)":i.stateBorder||i.nodeBorder};
  stroke-width: ${i.strokeWidth??1};
}
[data-look="neo"].statediagram-cluster rect.outer {
  rx: ${i.radius}px;
  ry: ${i.radius}px;
  filter: ${i.dropShadow?i.dropShadow.replace("url(#drop-shadow)",`url(${i.svgId}-drop-shadow)`):"none"}
}
`,"getStyles"),es=ts,_s={parser:_e,get db(){return new Qe(2)},renderer:qe,styles:es,init:e((i)=>{if(!i.state)i.state={};i.state.arrowMarkerAbsolute=i.arrowMarkerAbsolute},"init")};export{_s as diagram};
