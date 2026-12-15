import{e,un,t,u,S,p,g,A,m,v,w,b,r,s,qt,C}from"./chunk-scvyvgbm.js";import{M,n}from"./chunk-3wccgh0t.js";import{Li,Bi,Mi,Pt,We,Ft,$t,et,xt,Ut,ei,ti,mt,ri,ni,Ht,rr,Ke,Oi}from"./chunk-c4jcf337.js";var Me=n(function(te,ee){(function(i,a){typeof te=="object"&&typeof ee<"u"?ee.exports=a():typeof define=="function"&&define.amd?define(a):(i=typeof globalThis<"u"?globalThis:i||self).dayjs_plugin_isoWeek=a()})(te,function(){var i="day";return function(a,l,c){var d=function(R){return R.add(4-R.isoWeekday(),i)},T=l.prototype;T.isoWeekYear=function(){return d(this).year()},T.isoWeek=function(R){if(!this.$utils().u(R))return this.add(7*(R-this.isoWeek()),i);var P,tt,G,rt,N=d(this),H=(P=this.isoWeekYear(),tt=this.$u,G=(tt?c.utc:c)().year(P).startOf("year"),rt=4-G.isoWeekday(),G.isoWeekday()>4&&(rt+=7),G.add(rt,i));return N.diff(H,"week")+1},T.isoWeekday=function(R){return this.$utils().u(R)?this.day()||7:this.day(this.day()%7?R:R-7)};var I=T.startOf;T.startOf=function(R,P){var tt=this.$utils(),G=!!tt.u(P)||P;return tt.p(R)==="isoweek"?G?this.date(this.date()-(this.isoWeekday()-1)).startOf("day"):this.date(this.date()-1-(this.isoWeekday()-1)+7).endOf("day"):I.bind(this)(R,P)}}})});var Ee=n(function(ie,ne){(function(i,a){typeof ie=="object"&&typeof ne<"u"?ne.exports=a():typeof define=="function"&&define.amd?define(a):(i=typeof globalThis<"u"?globalThis:i||self).dayjs_plugin_customParseFormat=a()})(ie,function(){var i={LTS:"h:mm:ss A",LT:"h:mm A",L:"MM/DD/YYYY",LL:"MMMM D, YYYY",LLL:"MMMM D, YYYY h:mm A",LLLL:"dddd, MMMM D, YYYY h:mm A"},a=/(\[[^[]*\])|([-_:/.,()\s]+)|(A|a|Q|YYYY|YY?|ww?|MM?M?M?|Do|DD?|hh?|HH?|mm?|ss?|S{1,3}|z|ZZ?)/g,l=/\d/,c=/\d\d/,d=/\d\d?/,T=/\d*[^-_:/,()\s\d]+/,I={},R=function(W){return(W=+W)+(W>68?1900:2000)},P=function(W){return function(z){this[W]=+z}},tt=[/[+-]\d\d:?(\d\d)?|Z/,function(W){(this.zone||(this.zone={})).offset=function(z){if(!z)return 0;if(z==="Z")return 0;var V=z.match(/([+-]|\d\d)/g),K=60*V[1]+(+V[2]||0);return K===0?0:V[0]==="+"?-K:K}(W)}],G=function(W){var z=I[W];return z&&(z.indexOf?z:z.s.concat(z.f))},rt=function(W,z){var V,K=I.meridiem;if(K){for(var ot=1;ot<=24;ot+=1)if(W.indexOf(K(ot,0,z))>-1){V=ot>12;break}}else V=W===(z?"pm":"PM");return V},N={A:[T,function(W){this.afternoon=rt(W,!1)}],a:[T,function(W){this.afternoon=rt(W,!0)}],Q:[l,function(W){this.month=3*(W-1)+1}],S:[l,function(W){this.milliseconds=100*+W}],SS:[c,function(W){this.milliseconds=10*+W}],SSS:[/\d{3}/,function(W){this.milliseconds=+W}],s:[d,P("seconds")],ss:[d,P("seconds")],m:[d,P("minutes")],mm:[d,P("minutes")],H:[d,P("hours")],h:[d,P("hours")],HH:[d,P("hours")],hh:[d,P("hours")],D:[d,P("day")],DD:[c,P("day")],Do:[T,function(W){var z=I.ordinal,V=W.match(/\d+/);if(this.day=V[0],z)for(var K=1;K<=31;K+=1)z(K).replace(/\[|\]/g,"")===W&&(this.day=K)}],w:[d,P("week")],ww:[c,P("week")],M:[d,P("month")],MM:[c,P("month")],MMM:[T,function(W){var z=G("months"),V=(G("monthsShort")||z.map(function(K){return K.slice(0,3)})).indexOf(W)+1;if(V<1)throw Error();this.month=V%12||V}],MMMM:[T,function(W){var z=G("months").indexOf(W)+1;if(z<1)throw Error();this.month=z%12||z}],Y:[/[+-]?\d+/,P("year")],YY:[c,function(W){this.year=R(W)}],YYYY:[/\d{4}/,P("year")],Z:tt,ZZ:tt};function H(W){var z,V;z=W,V=I&&I.formats;for(var K=(W=z.replace(/(\[[^\]]+])|(LTS?|l{1,4}|L{1,4})/g,function(J,Q,D){var F=D&&D.toUpperCase();return Q||V[D]||i[D]||V[F].replace(/(\[[^\]]+])|(MMMM|MM|DD|dddd)/g,function(Y,O,f){return O||f.slice(1)})})).match(a),ot=K.length,ct=0;ct<ot;ct+=1){var Z=K[ct],L=N[Z],x=L&&L[0],B=L&&L[1];K[ct]=B?{regex:x,parser:B}:Z.replace(/^\[|\]$/g,"")}return function(J){for(var Q={},D=0,F=0;D<ot;D+=1){var Y=K[D];if(typeof Y=="string")F+=Y.length;else{var{regex:O,parser:f}=Y,E=J.slice(F),_=O.exec(E)[0];f.call(Q,_),J=J.replace(_,"")}}return function(y){var X=y.afternoon;if(X!==void 0){var o=y.hours;X?o<12&&(y.hours+=12):o===12&&(y.hours=0),delete y.afternoon}}(Q),Q}}return function(W,z,V){V.p.customParseFormat=!0,W&&W.parseTwoDigitYear&&(R=W.parseTwoDigitYear);var K=z.prototype,ot=K.parse;K.parse=function(ct){var{date:Z,utc:L,args:x}=ct;this.$u=L;var B=x[1];if(typeof B=="string"){var J=x[2]===!0,Q=x[3]===!0,D=J||Q,F=x[2];Q&&(F=x[2]),I=this.$locale(),!J&&F&&(I=V.Ls[F]),this.$d=function(E,_,y,X){try{if(["x","X"].indexOf(_)>-1)return new Date((_==="X"?1000:1)*E);var o=H(_)(E),{year:U,month:k,day:lt,hours:h,minutes:j,seconds:q,milliseconds:st,zone:at,week:it}=o,nt=new Date,pt=lt||(U||k?1:nt.getDate()),vt=U||nt.getFullYear(),Dt=0;U&&!k||(Dt=k>0?k-1:nt.getMonth());var St,Ct=h||0,ut=j||0,wt=q||0,yt=st||0;return at?new Date(Date.UTC(vt,Dt,pt,Ct,ut,wt,yt+60*at.offset*1000)):y?new Date(Date.UTC(vt,Dt,pt,Ct,ut,wt,yt)):(St=new Date(vt,Dt,pt,Ct,ut,wt,yt),it&&(St=X(St).week(it).toDate()),St)}catch(ft){return new Date("")}}(Z,B,L,V),this.init(),F&&F!==!0&&(this.$L=this.locale(F).$L),D&&Z!=this.format(B)&&(this.$d=new Date("")),I={}}else if(B instanceof Array)for(var Y=B.length,O=1;O<=Y;O+=1){x[1]=B[O-1];var f=V.apply(this,x);if(f.isValid()){this.$d=f.$d,this.$L=f.$L,this.init();break}O===Y&&(this.$d=new Date(""))}else ot.call(this,ct)}}})});var Ie=n(function(re,se){(function(i,a){typeof re=="object"&&typeof se<"u"?se.exports=a():typeof define=="function"&&define.amd?define(a):(i=typeof globalThis<"u"?globalThis:i||self).dayjs_plugin_advancedFormat=a()})(re,function(){return function(i,a){var l=a.prototype,c=l.format;l.format=function(d){var T=this,I=this.$locale();if(!this.isValid())return c.bind(this)(d);var R=this.$utils(),P=(d||"YYYY-MM-DDTHH:mm:ssZ").replace(/\[([^\]]+)]|Q|wo|ww|w|WW|W|zzz|z|gggg|GGGG|Do|X|x|k{1,2}|S/g,function(tt){switch(tt){case"Q":return Math.ceil((T.$M+1)/3);case"Do":return I.ordinal(T.$D);case"gggg":return T.weekYear();case"GGGG":return T.isoWeekYear();case"wo":return I.ordinal(T.week(),"W");case"w":case"ww":return R.s(T.week(),tt==="w"?1:2,"0");case"W":case"WW":return R.s(T.isoWeek(),tt==="W"?1:2,"0");case"k":case"kk":return R.s(String(T.$H===0?24:T.$H),tt==="k"?1:2,"0");case"X":return Math.floor(T.$d.getTime()/1000);case"x":return T.$d.getTime();case"z":return"["+T.offsetName()+"]";case"zzz":return"["+T.offsetName("long")+"]";default:return tt}});return c.bind(this)(P)}}})});var Ye=n(function(ae,oe){(function(i,a){typeof ae=="object"&&typeof oe<"u"?oe.exports=a():typeof define=="function"&&define.amd?define(a):(i=typeof globalThis<"u"?globalThis:i||self).dayjs_plugin_duration=a()})(ae,function(){var i,a,l=1000,c=60000,d=3600000,T=86400000,I=31536000000,R=2628000000,P=/^(-|\+)?P(?:([-+]?[0-9,.]*)Y)?(?:([-+]?[0-9,.]*)M)?(?:([-+]?[0-9,.]*)W)?(?:([-+]?[0-9,.]*)D)?(?:T(?:([-+]?[0-9,.]*)H)?(?:([-+]?[0-9,.]*)M)?(?:([-+]?[0-9,.]*)S)?)?$/,tt=/\[([^\]]+)]|YYYY|YY|Y|M{1,2}|D{1,2}|H{1,2}|m{1,2}|s{1,2}|SSS/g,G={years:I,months:R,days:T,hours:d,minutes:c,seconds:l,milliseconds:1,weeks:604800000},rt=function(Z){return Z instanceof ot},N=function(Z,L,x){return new ot(Z,x,L.$l)},H=function(Z){return a.p(Z)+"s"},W=function(Z){return Z<0},z=function(Z){return W(Z)?Math.ceil(Z):Math.floor(Z)},V=function(Z){return Math.abs(Z)},K=function(Z,L){return Z?W(Z)?{negative:!0,format:""+V(Z)+L}:{negative:!1,format:""+Z+L}:{negative:!1,format:""}},ot=function(){function Z(x,B,J){var Q=this;if(this.$d={},this.$l=J,x===void 0&&(this.$ms=0,this.parseFromMilliseconds()),B)return N(x*G[H(B)],this);if(typeof x=="number")return this.$ms=x,this.parseFromMilliseconds(),this;if(typeof x=="object")return Object.keys(x).forEach(function(Y){Q.$d[H(Y)]=x[Y]}),this.calMilliseconds(),this;if(typeof x=="string"){var D=x.match(P);if(D){var F=D.slice(2).map(function(Y){return Y!=null?Number(Y):0});return this.$d.years=F[0],this.$d.months=F[1],this.$d.weeks=F[2],this.$d.days=F[3],this.$d.hours=F[4],this.$d.minutes=F[5],this.$d.seconds=F[6],this.calMilliseconds(),this}}return this}var L=Z.prototype;return L.calMilliseconds=function(){var x=this;this.$ms=Object.keys(this.$d).reduce(function(B,J){return B+(x.$d[J]||0)*G[J]},0)},L.parseFromMilliseconds=function(){var x=this.$ms;this.$d.years=z(x/I),x%=I,this.$d.months=z(x/R),x%=R,this.$d.days=z(x/T),x%=T,this.$d.hours=z(x/d),x%=d,this.$d.minutes=z(x/c),x%=c,this.$d.seconds=z(x/l),x%=l,this.$d.milliseconds=x},L.toISOString=function(){var x=K(this.$d.years,"Y"),B=K(this.$d.months,"M"),J=+this.$d.days||0;this.$d.weeks&&(J+=7*this.$d.weeks);var Q=K(J,"D"),D=K(this.$d.hours,"H"),F=K(this.$d.minutes,"M"),Y=this.$d.seconds||0;this.$d.milliseconds&&(Y+=this.$d.milliseconds/1000,Y=Math.round(1000*Y)/1000);var O=K(Y,"S"),f=x.negative||B.negative||Q.negative||D.negative||F.negative||O.negative,E=D.format||F.format||O.format?"T":"",_=(f?"-":"")+"P"+x.format+B.format+Q.format+E+D.format+F.format+O.format;return _==="P"||_==="-P"?"P0D":_},L.toJSON=function(){return this.toISOString()},L.format=function(x){var B=x||"YYYY-MM-DDTHH:mm:ss",J={Y:this.$d.years,YY:a.s(this.$d.years,2,"0"),YYYY:a.s(this.$d.years,4,"0"),M:this.$d.months,MM:a.s(this.$d.months,2,"0"),D:this.$d.days,DD:a.s(this.$d.days,2,"0"),H:this.$d.hours,HH:a.s(this.$d.hours,2,"0"),m:this.$d.minutes,mm:a.s(this.$d.minutes,2,"0"),s:this.$d.seconds,ss:a.s(this.$d.seconds,2,"0"),SSS:a.s(this.$d.milliseconds,3,"0")};return B.replace(tt,function(Q,D){return D||String(J[Q])})},L.as=function(x){return this.$ms/G[H(x)]},L.get=function(x){var B=this.$ms,J=H(x);return J==="milliseconds"?B%=1000:B=J==="weeks"?z(B/G[J]):this.$d[J],B||0},L.add=function(x,B,J){var Q;return Q=B?x*G[H(B)]:rt(x)?x.$ms:N(x,this).$ms,N(this.$ms+Q*(J?-1:1),this)},L.subtract=function(x,B){return this.add(x,B,!0)},L.locale=function(x){var B=this.clone();return B.$l=x,B},L.clone=function(){return N(this.$ms,this)},L.humanize=function(x){return i().add(this.$ms,"ms").locale(this.$l).fromNow(!x)},L.valueOf=function(){return this.asMilliseconds()},L.milliseconds=function(){return this.get("milliseconds")},L.asMilliseconds=function(){return this.as("milliseconds")},L.seconds=function(){return this.get("seconds")},L.asSeconds=function(){return this.as("seconds")},L.minutes=function(){return this.get("minutes")},L.asMinutes=function(){return this.as("minutes")},L.hours=function(){return this.get("hours")},L.asHours=function(){return this.as("hours")},L.days=function(){return this.get("days")},L.asDays=function(){return this.as("days")},L.weeks=function(){return this.get("weeks")},L.asWeeks=function(){return this.as("weeks")},L.months=function(){return this.get("months")},L.asMonths=function(){return this.as("months")},L.years=function(){return this.get("years")},L.asYears=function(){return this.as("years")},Z}(),ct=function(Z,L,x){return Z.add(L.years()*x,"y").add(L.months()*x,"M").add(L.days()*x,"d").add(L.hours()*x,"h").add(L.minutes()*x,"m").add(L.seconds()*x,"s").add(L.milliseconds()*x,"ms")};return function(Z,L,x){i=x,a=x().$utils(),x.duration=function(Q,D){var F=x.locale();return N(Q,{$l:F},D)},x.isDuration=rt;var B=L.prototype.add,J=L.prototype.subtract;L.prototype.add=function(Q,D){return rt(Q)?ct(this,Q,1):B.bind(this)(Q,D)},L.prototype.subtract=function(Q,D){return rt(Q)?ct(this,Q,-1):J.bind(this)(Q,D)}}})});function Qe(i){return i}var Nt=1,Kt=2,Jt=3,Rt=4,_e=0.000001;function Je(i){return"translate("+i+",0)"}function ii(i){return"translate(0,"+i+")"}function si(i){return(a)=>+i(a)}function ai(i,a){if(a=Math.max(0,i.bandwidth()-a*2)/2,i.round())a=Math.round(a);return(l)=>+i(l)+a}function oi(){return!this.__axis}function De(i,a){var l=[],c=null,d=null,T=6,I=6,R=3,P=typeof window<"u"&&window.devicePixelRatio>1?0:0.5,tt=i===Nt||i===Rt?-1:1,G=i===Rt||i===Kt?"x":"y",rt=i===Nt||i===Jt?Je:ii;function N(H){var W=c==null?a.ticks?a.ticks.apply(a,l):a.domain():c,z=d==null?a.tickFormat?a.tickFormat.apply(a,l):Qe:d,V=Math.max(T,0)+R,K=a.range(),ot=+K[0]+P,ct=+K[K.length-1]+P,Z=(a.bandwidth?ai:si)(a.copy(),P),L=H.selection?H.selection():H,x=L.selectAll(".domain").data([null]),B=L.selectAll(".tick").data(W,a).order(),J=B.exit(),Q=B.enter().append("g").attr("class","tick"),D=B.select("line"),F=B.select("text");if(x=x.merge(x.enter().insert("path",".tick").attr("class","domain").attr("stroke","currentColor")),B=B.merge(Q),D=D.merge(Q.append("line").attr("stroke","currentColor").attr(G+"2",tt*T)),F=F.merge(Q.append("text").attr("fill","currentColor").attr(G,tt*V).attr("dy",i===Nt?"0em":i===Jt?"0.71em":"0.32em")),H!==L)x=x.transition(H),B=B.transition(H),D=D.transition(H),F=F.transition(H),J=J.transition(H).attr("opacity",_e).attr("transform",function(Y){return isFinite(Y=Z(Y))?rt(Y+P):this.getAttribute("transform")}),Q.attr("opacity",_e).attr("transform",function(Y){var O=this.parentNode.__axis;return rt((O&&isFinite(O=O(Y))?O:Z(Y))+P)});J.remove(),x.attr("d",i===Rt||i===Kt?I?"M"+tt*I+","+ot+"H"+P+"V"+ct+"H"+tt*I:"M"+P+","+ot+"V"+ct:I?"M"+ot+","+tt*I+"V"+P+"H"+ct+"V"+tt*I:"M"+ot+","+P+"H"+ct),B.attr("opacity",1).attr("transform",function(Y){return rt(Z(Y)+P)}),D.attr(G+"2",tt*T),F.attr(G,tt*V).text(z),L.filter(oi).attr("fill","none").attr("font-size",10).attr("font-family","sans-serif").attr("text-anchor",i===Kt?"start":i===Rt?"end":"middle"),L.each(function(){this.__axis=Z})}return N.scale=function(H){return arguments.length?(a=H,N):a},N.ticks=function(){return l=Array.from(arguments),N},N.tickArguments=function(H){return arguments.length?(l=H==null?[]:Array.from(H),N):l.slice()},N.tickValues=function(H){return arguments.length?(c=H==null?null:Array.from(H),N):c&&c.slice()},N.tickFormat=function(H){return arguments.length?(d=H,N):d},N.tickSize=function(H){return arguments.length?(T=I=+H,N):T},N.tickSizeInner=function(H){return arguments.length?(T=+H,N):T},N.tickSizeOuter=function(H){return arguments.length?(I=+H,N):I},N.tickPadding=function(H){return arguments.length?(R=+H,N):R},N.offset=function(H){return arguments.length?(P=+H,N):P},N}function Se(i){return De(Nt,i)}function Ce(i){return De(Jt,i)}var Fe=M(qt(),1),ht=M(un(),1),Oe=M(Me(),1),Ve=M(Ee(),1),Pe=M(Ie(),1),It=M(un(),1),Ze=M(Ye(),1);var le=function(){var i=e(function(O,f,E,_){for(E=E||{},_=O.length;_--;E[O[_]]=f);return E},"o"),a=[6,8,10,12,13,14,15,16,17,18,20,21,22,23,24,25,26,27,28,29,30,31,33,35,36,38,40],l=[1,26],c=[1,27],d=[1,28],T=[1,29],I=[1,30],R=[1,31],P=[1,32],tt=[1,33],G=[1,34],rt=[1,9],N=[1,10],H=[1,11],W=[1,12],z=[1,13],V=[1,14],K=[1,15],ot=[1,16],ct=[1,19],Z=[1,20],L=[1,21],x=[1,22],B=[1,23],J=[1,25],Q=[1,35],D={trace:e(function(){},"trace"),yy:{},symbols_:{error:2,start:3,gantt:4,document:5,EOF:6,line:7,SPACE:8,statement:9,NL:10,weekday:11,weekday_monday:12,weekday_tuesday:13,weekday_wednesday:14,weekday_thursday:15,weekday_friday:16,weekday_saturday:17,weekday_sunday:18,weekend:19,weekend_friday:20,weekend_saturday:21,dateFormat:22,inclusiveEndDates:23,topAxis:24,axisFormat:25,tickInterval:26,excludes:27,includes:28,todayMarker:29,title:30,acc_title:31,acc_title_value:32,acc_descr:33,acc_descr_value:34,acc_descr_multiline_value:35,section:36,clickStatement:37,taskTxt:38,taskData:39,click:40,callbackname:41,callbackargs:42,href:43,clickStatementDebug:44,$accept:0,$end:1},terminals_:{2:"error",4:"gantt",6:"EOF",8:"SPACE",10:"NL",12:"weekday_monday",13:"weekday_tuesday",14:"weekday_wednesday",15:"weekday_thursday",16:"weekday_friday",17:"weekday_saturday",18:"weekday_sunday",20:"weekend_friday",21:"weekend_saturday",22:"dateFormat",23:"inclusiveEndDates",24:"topAxis",25:"axisFormat",26:"tickInterval",27:"excludes",28:"includes",29:"todayMarker",30:"title",31:"acc_title",32:"acc_title_value",33:"acc_descr",34:"acc_descr_value",35:"acc_descr_multiline_value",36:"section",38:"taskTxt",39:"taskData",40:"click",41:"callbackname",42:"callbackargs",43:"href"},productions_:[0,[3,3],[5,0],[5,2],[7,2],[7,1],[7,1],[7,1],[11,1],[11,1],[11,1],[11,1],[11,1],[11,1],[11,1],[19,1],[19,1],[9,1],[9,1],[9,1],[9,1],[9,1],[9,1],[9,1],[9,1],[9,1],[9,1],[9,1],[9,2],[9,2],[9,1],[9,1],[9,1],[9,2],[37,2],[37,3],[37,3],[37,4],[37,3],[37,4],[37,2],[44,2],[44,3],[44,3],[44,4],[44,3],[44,4],[44,2]],performAction:e(function(f,E,_,y,X,o,U){var k=o.length-1;switch(X){case 1:return o[k-1];case 2:this.$=[];break;case 3:o[k-1].push(o[k]),this.$=o[k-1];break;case 4:case 5:this.$=o[k];break;case 6:case 7:this.$=[];break;case 8:y.setWeekday("monday");break;case 9:y.setWeekday("tuesday");break;case 10:y.setWeekday("wednesday");break;case 11:y.setWeekday("thursday");break;case 12:y.setWeekday("friday");break;case 13:y.setWeekday("saturday");break;case 14:y.setWeekday("sunday");break;case 15:y.setWeekend("friday");break;case 16:y.setWeekend("saturday");break;case 17:y.setDateFormat(o[k].substr(11)),this.$=o[k].substr(11);break;case 18:y.enableInclusiveEndDates(),this.$=o[k].substr(18);break;case 19:y.TopAxis(),this.$=o[k].substr(8);break;case 20:y.setAxisFormat(o[k].substr(11)),this.$=o[k].substr(11);break;case 21:y.setTickInterval(o[k].substr(13)),this.$=o[k].substr(13);break;case 22:y.setExcludes(o[k].substr(9)),this.$=o[k].substr(9);break;case 23:y.setIncludes(o[k].substr(9)),this.$=o[k].substr(9);break;case 24:y.setTodayMarker(o[k].substr(12)),this.$=o[k].substr(12);break;case 27:y.setDiagramTitle(o[k].substr(6)),this.$=o[k].substr(6);break;case 28:this.$=o[k].trim(),y.setAccTitle(this.$);break;case 29:case 30:this.$=o[k].trim(),y.setAccDescription(this.$);break;case 31:y.addSection(o[k].substr(8)),this.$=o[k].substr(8);break;case 33:y.addTask(o[k-1],o[k]),this.$="task";break;case 34:this.$=o[k-1],y.setClickEvent(o[k-1],o[k],null);break;case 35:this.$=o[k-2],y.setClickEvent(o[k-2],o[k-1],o[k]);break;case 36:this.$=o[k-2],y.setClickEvent(o[k-2],o[k-1],null),y.setLink(o[k-2],o[k]);break;case 37:this.$=o[k-3],y.setClickEvent(o[k-3],o[k-2],o[k-1]),y.setLink(o[k-3],o[k]);break;case 38:this.$=o[k-2],y.setClickEvent(o[k-2],o[k],null),y.setLink(o[k-2],o[k-1]);break;case 39:this.$=o[k-3],y.setClickEvent(o[k-3],o[k-1],o[k]),y.setLink(o[k-3],o[k-2]);break;case 40:this.$=o[k-1],y.setLink(o[k-1],o[k]);break;case 41:case 47:this.$=o[k-1]+" "+o[k];break;case 42:case 43:case 45:this.$=o[k-2]+" "+o[k-1]+" "+o[k];break;case 44:case 46:this.$=o[k-3]+" "+o[k-2]+" "+o[k-1]+" "+o[k];break}},"anonymous"),table:[{3:1,4:[1,2]},{1:[3]},i(a,[2,2],{5:3}),{6:[1,4],7:5,8:[1,6],9:7,10:[1,8],11:17,12:l,13:c,14:d,15:T,16:I,17:R,18:P,19:18,20:tt,21:G,22:rt,23:N,24:H,25:W,26:z,27:V,28:K,29:ot,30:ct,31:Z,33:L,35:x,36:B,37:24,38:J,40:Q},i(a,[2,7],{1:[2,1]}),i(a,[2,3]),{9:36,11:17,12:l,13:c,14:d,15:T,16:I,17:R,18:P,19:18,20:tt,21:G,22:rt,23:N,24:H,25:W,26:z,27:V,28:K,29:ot,30:ct,31:Z,33:L,35:x,36:B,37:24,38:J,40:Q},i(a,[2,5]),i(a,[2,6]),i(a,[2,17]),i(a,[2,18]),i(a,[2,19]),i(a,[2,20]),i(a,[2,21]),i(a,[2,22]),i(a,[2,23]),i(a,[2,24]),i(a,[2,25]),i(a,[2,26]),i(a,[2,27]),{32:[1,37]},{34:[1,38]},i(a,[2,30]),i(a,[2,31]),i(a,[2,32]),{39:[1,39]},i(a,[2,8]),i(a,[2,9]),i(a,[2,10]),i(a,[2,11]),i(a,[2,12]),i(a,[2,13]),i(a,[2,14]),i(a,[2,15]),i(a,[2,16]),{41:[1,40],43:[1,41]},i(a,[2,4]),i(a,[2,28]),i(a,[2,29]),i(a,[2,33]),i(a,[2,34],{42:[1,42],43:[1,43]}),i(a,[2,40],{41:[1,44]}),i(a,[2,35],{43:[1,45]}),i(a,[2,36]),i(a,[2,38],{42:[1,46]}),i(a,[2,37]),i(a,[2,39])],defaultActions:{},parseError:e(function(f,E){if(E.recoverable)this.trace(f);else{var _=Error(f);throw _.hash=E,_}},"parseError"),parse:e(function(f){var E=this,_=[0],y=[],X=[null],o=[],U=this.table,k="",lt=0,h=0,j=0,q=2,st=1,at=o.slice.call(arguments,1),it=Object.create(this.lexer),nt={yy:{}};for(var pt in this.yy)if(Object.prototype.hasOwnProperty.call(this.yy,pt))nt.yy[pt]=this.yy[pt];if(it.setInput(f,nt.yy),nt.yy.lexer=it,nt.yy.parser=this,typeof it.yylloc>"u")it.yylloc={};var vt=it.yylloc;o.push(vt);var Dt=it.options&&it.options.ranges;if(typeof nt.yy.parseError==="function")this.parseError=nt.yy.parseError;else this.parseError=Object.getPrototypeOf(this).parseError;function St(kt){_.length=_.length-2*kt,X.length=X.length-kt,o.length=o.length-kt}e(St,"popStack");function Ct(){var kt=y.pop()||it.lex()||st;if(typeof kt!=="number"){if(kt instanceof Array)y=kt,kt=y.pop();kt=E.symbols_[kt]||kt}return kt}e(Ct,"lex");var ut,wt,yt,ft,nn,Zt,Mt={},Vt,Tt,we,zt;while(!0){if(yt=_[_.length-1],this.defaultActions[yt])ft=this.defaultActions[yt];else{if(ut===null||typeof ut>"u")ut=Ct();ft=U[yt]&&U[yt][ut]}if(typeof ft>"u"||!ft.length||!ft[0]){var Qt="";zt=[];for(Vt in U[yt])if(this.terminals_[Vt]&&Vt>q)zt.push("'"+this.terminals_[Vt]+"'");if(it.showPosition)Qt="Parse error on line "+(lt+1)+`:
`+it.showPosition()+`
Expecting `+zt.join(", ")+", got '"+(this.terminals_[ut]||ut)+"'";else Qt="Parse error on line "+(lt+1)+": Unexpected "+(ut==st?"end of input":"'"+(this.terminals_[ut]||ut)+"'");this.parseError(Qt,{text:it.match,token:this.terminals_[ut]||ut,line:it.yylineno,loc:vt,expected:zt})}if(ft[0]instanceof Array&&ft.length>1)throw Error("Parse Error: multiple actions possible at state: "+yt+", token: "+ut);switch(ft[0]){case 1:if(_.push(ut),X.push(it.yytext),o.push(it.yylloc),_.push(ft[1]),ut=null,!wt){if(h=it.yyleng,k=it.yytext,lt=it.yylineno,vt=it.yylloc,j>0)j--}else ut=wt,wt=null;break;case 2:if(Tt=this.productions_[ft[1]][1],Mt.$=X[X.length-Tt],Mt._$={first_line:o[o.length-(Tt||1)].first_line,last_line:o[o.length-1].last_line,first_column:o[o.length-(Tt||1)].first_column,last_column:o[o.length-1].last_column},Dt)Mt._$.range=[o[o.length-(Tt||1)].range[0],o[o.length-1].range[1]];if(Zt=this.performAction.apply(Mt,[k,h,lt,nt.yy,ft[1],X,o].concat(at)),typeof Zt<"u")return Zt;if(Tt)_=_.slice(0,-1*Tt*2),X=X.slice(0,-1*Tt),o=o.slice(0,-1*Tt);_.push(this.productions_[ft[1]][0]),X.push(Mt.$),o.push(Mt._$),we=U[_[_.length-2]][_[_.length-1]],_.push(we);break;case 3:return!0}}return!0},"parse")},F=function(){var O={EOF:1,parseError:e(function(E,_){if(this.yy.parser)this.yy.parser.parseError(E,_);else throw Error(E)},"parseError"),setInput:e(function(f,E){if(this.yy=E||this.yy||{},this._input=f,this._more=this._backtrack=this.done=!1,this.yylineno=this.yyleng=0,this.yytext=this.matched=this.match="",this.conditionStack=["INITIAL"],this.yylloc={first_line:1,first_column:0,last_line:1,last_column:0},this.options.ranges)this.yylloc.range=[0,0];return this.offset=0,this},"setInput"),input:e(function(){var f=this._input[0];this.yytext+=f,this.yyleng++,this.offset++,this.match+=f,this.matched+=f;var E=f.match(/(?:\r\n?|\n).*/g);if(E)this.yylineno++,this.yylloc.last_line++;else this.yylloc.last_column++;if(this.options.ranges)this.yylloc.range[1]++;return this._input=this._input.slice(1),f},"input"),unput:e(function(f){var E=f.length,_=f.split(/(?:\r\n?|\n)/g);this._input=f+this._input,this.yytext=this.yytext.substr(0,this.yytext.length-E),this.offset-=E;var y=this.match.split(/(?:\r\n?|\n)/g);if(this.match=this.match.substr(0,this.match.length-1),this.matched=this.matched.substr(0,this.matched.length-1),_.length-1)this.yylineno-=_.length-1;var X=this.yylloc.range;if(this.yylloc={first_line:this.yylloc.first_line,last_line:this.yylineno+1,first_column:this.yylloc.first_column,last_column:_?(_.length===y.length?this.yylloc.first_column:0)+y[y.length-_.length].length-_[0].length:this.yylloc.first_column-E},this.options.ranges)this.yylloc.range=[X[0],X[0]+this.yyleng-E];return this.yyleng=this.yytext.length,this},"unput"),more:e(function(){return this._more=!0,this},"more"),reject:e(function(){if(this.options.backtrack_lexer)this._backtrack=!0;else return this.parseError("Lexical error on line "+(this.yylineno+1)+`. You can only invoke reject() in the lexer when the lexer is of the backtracking persuasion (options.backtrack_lexer = true).
`+this.showPosition(),{text:"",token:null,line:this.yylineno});return this},"reject"),less:e(function(f){this.unput(this.match.slice(f))},"less"),pastInput:e(function(){var f=this.matched.substr(0,this.matched.length-this.match.length);return(f.length>20?"...":"")+f.substr(-20).replace(/\n/g,"")},"pastInput"),upcomingInput:e(function(){var f=this.match;if(f.length<20)f+=this._input.substr(0,20-f.length);return(f.substr(0,20)+(f.length>20?"...":"")).replace(/\n/g,"")},"upcomingInput"),showPosition:e(function(){var f=this.pastInput(),E=Array(f.length+1).join("-");return f+this.upcomingInput()+`
`+E+"^"},"showPosition"),test_match:e(function(f,E){var _,y,X;if(this.options.backtrack_lexer){if(X={yylineno:this.yylineno,yylloc:{first_line:this.yylloc.first_line,last_line:this.last_line,first_column:this.yylloc.first_column,last_column:this.yylloc.last_column},yytext:this.yytext,match:this.match,matches:this.matches,matched:this.matched,yyleng:this.yyleng,offset:this.offset,_more:this._more,_input:this._input,yy:this.yy,conditionStack:this.conditionStack.slice(0),done:this.done},this.options.ranges)X.yylloc.range=this.yylloc.range.slice(0)}if(y=f[0].match(/(?:\r\n?|\n).*/g),y)this.yylineno+=y.length;if(this.yylloc={first_line:this.yylloc.last_line,last_line:this.yylineno+1,first_column:this.yylloc.last_column,last_column:y?y[y.length-1].length-y[y.length-1].match(/\r?\n?/)[0].length:this.yylloc.last_column+f[0].length},this.yytext+=f[0],this.match+=f[0],this.matches=f,this.yyleng=this.yytext.length,this.options.ranges)this.yylloc.range=[this.offset,this.offset+=this.yyleng];if(this._more=!1,this._backtrack=!1,this._input=this._input.slice(f[0].length),this.matched+=f[0],_=this.performAction.call(this,this.yy,this,E,this.conditionStack[this.conditionStack.length-1]),this.done&&this._input)this.done=!1;if(_)return _;else if(this._backtrack){for(var o in X)this[o]=X[o];return!1}return!1},"test_match"),next:e(function(){if(this.done)return this.EOF;if(!this._input)this.done=!0;var f,E,_,y;if(!this._more)this.yytext="",this.match="";var X=this._currentRules();for(var o=0;o<X.length;o++)if(_=this._input.match(this.rules[X[o]]),_&&(!E||_[0].length>E[0].length)){if(E=_,y=o,this.options.backtrack_lexer)if(f=this.test_match(_,X[o]),f!==!1)return f;else if(this._backtrack){E=!1;continue}else return!1;else if(!this.options.flex)break}if(E){if(f=this.test_match(E,X[y]),f!==!1)return f;return!1}if(this._input==="")return this.EOF;else return this.parseError("Lexical error on line "+(this.yylineno+1)+`. Unrecognized text.
`+this.showPosition(),{text:"",token:null,line:this.yylineno})},"next"),lex:e(function(){var E=this.next();if(E)return E;else return this.lex()},"lex"),begin:e(function(E){this.conditionStack.push(E)},"begin"),popState:e(function(){var E=this.conditionStack.length-1;if(E>0)return this.conditionStack.pop();else return this.conditionStack[0]},"popState"),_currentRules:e(function(){if(this.conditionStack.length&&this.conditionStack[this.conditionStack.length-1])return this.conditions[this.conditionStack[this.conditionStack.length-1]].rules;else return this.conditions.INITIAL.rules},"_currentRules"),topState:e(function(E){if(E=this.conditionStack.length-1-Math.abs(E||0),E>=0)return this.conditionStack[E];else return"INITIAL"},"topState"),pushState:e(function(E){this.begin(E)},"pushState"),stateStackSize:e(function(){return this.conditionStack.length},"stateStackSize"),options:{"case-insensitive":!0},performAction:e(function(E,_,y,X){var o=X;switch(y){case 0:return this.begin("open_directive"),"open_directive";break;case 1:return this.begin("acc_title"),31;break;case 2:return this.popState(),"acc_title_value";break;case 3:return this.begin("acc_descr"),33;break;case 4:return this.popState(),"acc_descr_value";break;case 5:this.begin("acc_descr_multiline");break;case 6:this.popState();break;case 7:return"acc_descr_multiline_value";case 8:break;case 9:break;case 10:break;case 11:return 10;case 12:break;case 13:break;case 14:this.begin("href");break;case 15:this.popState();break;case 16:return 43;case 17:this.begin("callbackname");break;case 18:this.popState();break;case 19:this.popState(),this.begin("callbackargs");break;case 20:return 41;case 21:this.popState();break;case 22:return 42;case 23:this.begin("click");break;case 24:this.popState();break;case 25:return 40;case 26:return 4;case 27:return 22;case 28:return 23;case 29:return 24;case 30:return 25;case 31:return 26;case 32:return 28;case 33:return 27;case 34:return 29;case 35:return 12;case 36:return 13;case 37:return 14;case 38:return 15;case 39:return 16;case 40:return 17;case 41:return 18;case 42:return 20;case 43:return 21;case 44:return"date";case 45:return 30;case 46:return"accDescription";case 47:return 36;case 48:return 38;case 49:return 39;case 50:return":";case 51:return 6;case 52:return"INVALID"}},"anonymous"),rules:[/^(?:%%\{)/i,/^(?:accTitle\s*:\s*)/i,/^(?:(?!\n||)*[^\n]*)/i,/^(?:accDescr\s*:\s*)/i,/^(?:(?!\n||)*[^\n]*)/i,/^(?:accDescr\s*\{\s*)/i,/^(?:[\}])/i,/^(?:[^\}]*)/i,/^(?:%%(?!\{)*[^\n]*)/i,/^(?:[^\}]%%*[^\n]*)/i,/^(?:%%*[^\n]*[\n]*)/i,/^(?:[\n]+)/i,/^(?:\s+)/i,/^(?:%[^\n]*)/i,/^(?:href[\s]+["])/i,/^(?:["])/i,/^(?:[^"]*)/i,/^(?:call[\s]+)/i,/^(?:\([\s]*\))/i,/^(?:\()/i,/^(?:[^(]*)/i,/^(?:\))/i,/^(?:[^)]*)/i,/^(?:click[\s]+)/i,/^(?:[\s\n])/i,/^(?:[^\s\n]*)/i,/^(?:gantt\b)/i,/^(?:dateFormat\s[^#\n;]+)/i,/^(?:inclusiveEndDates\b)/i,/^(?:topAxis\b)/i,/^(?:axisFormat\s[^#\n;]+)/i,/^(?:tickInterval\s[^#\n;]+)/i,/^(?:includes\s[^#\n;]+)/i,/^(?:excludes\s[^#\n;]+)/i,/^(?:todayMarker\s[^\n;]+)/i,/^(?:weekday\s+monday\b)/i,/^(?:weekday\s+tuesday\b)/i,/^(?:weekday\s+wednesday\b)/i,/^(?:weekday\s+thursday\b)/i,/^(?:weekday\s+friday\b)/i,/^(?:weekday\s+saturday\b)/i,/^(?:weekday\s+sunday\b)/i,/^(?:weekend\s+friday\b)/i,/^(?:weekend\s+saturday\b)/i,/^(?:\d\d\d\d-\d\d-\d\d\b)/i,/^(?:title\s[^\n]+)/i,/^(?:accDescription\s[^#\n;]+)/i,/^(?:section\s[^\n]+)/i,/^(?:[^:\n]+)/i,/^(?::[^#\n;]+)/i,/^(?::)/i,/^(?:$)/i,/^(?:.)/i],conditions:{acc_descr_multiline:{rules:[6,7],inclusive:!1},acc_descr:{rules:[4],inclusive:!1},acc_title:{rules:[2],inclusive:!1},callbackargs:{rules:[21,22],inclusive:!1},callbackname:{rules:[18,19,20],inclusive:!1},href:{rules:[15,16],inclusive:!1},click:{rules:[24,25],inclusive:!1},INITIAL:{rules:[0,1,3,5,8,9,10,11,12,13,14,17,23,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52],inclusive:!0}}};return O}();D.lexer=F;function Y(){this.yy={}}return e(Y,"Parser"),Y.prototype=D,D.Parser=Y,new Y}();le.parser=le;var ci=le;ht.default.extend(Oe.default);ht.default.extend(Ve.default);ht.default.extend(Pe.default);var $e={friday:5,saturday:6},gt="",he="",me=void 0,ke="",At=[],Lt=[],ye=new Map,ge=[],Gt=[],Ot="",pe="",ze=["active","done","crit","milestone","vert"],ve=[],Et="",Wt=!1,Te=!1,be="sunday",Xt="saturday",ue=0,li=e(function(){ge=[],Gt=[],Ot="",ve=[],Bt=0,fe=void 0,jt=void 0,dt=[],gt="",he="",pe="",me=void 0,ke="",At=[],Lt=[],Wt=!1,Te=!1,ue=0,ye=new Map,Et="",p(),be="sunday",Xt="saturday"},"clear"),ui=e(function(i){Et=i},"setDiagramId"),di=e(function(i){he=i},"setAxisFormat"),fi=e(function(){return he},"getAxisFormat"),hi=e(function(i){me=i},"setTickInterval"),mi=e(function(){return me},"getTickInterval"),ki=e(function(i){ke=i},"setTodayMarker"),yi=e(function(){return ke},"getTodayMarker"),gi=e(function(i){gt=i},"setDateFormat"),pi=e(function(){Wt=!0},"enableInclusiveEndDates"),vi=e(function(){return Wt},"endDatesAreInclusive"),Ti=e(function(){Te=!0},"enableTopAxis"),bi=e(function(){return Te},"topAxisEnabled"),xi=e(function(i){pe=i},"setDisplayMode"),wi=e(function(){return pe},"getDisplayMode"),_i=e(function(){return gt},"getDateFormat"),Re=e((i,a)=>{let l=a.toLowerCase().split(/[\s,]+/).filter((c)=>c!=="");return[...new Set([...i,...l])]},"mergeTokens"),Di=e(function(i){At=Re(At,i)},"setIncludes"),Si=e(function(){return At},"getIncludes"),Ci=e(function(i){Lt=Re(Lt,i)},"setExcludes"),Ei=e(function(){return Lt},"getExcludes"),Ii=e(function(){return ye},"getLinks"),Yi=e(function(i){Ot=i,ge.push(i)},"addSection"),$i=e(function(){return ge},"getSections"),Ai=e(function(){let i=Ae(),a=10,l=0;while(!i&&l<a)i=Ae(),l++;return Gt=dt,Gt},"getTasks"),Ne=e(function(i,a,l,c){let d=i.format(a.trim()),T=i.format("YYYY-MM-DD");if(c.includes(d)||c.includes(T))return!1;if(l.includes("weekends")&&(i.isoWeekday()===$e[Xt]||i.isoWeekday()===$e[Xt]+1))return!0;if(l.includes(i.format("dddd").toLowerCase()))return!0;return l.includes(d)||l.includes(T)},"isInvalidDate"),Fi=e(function(i){be=i},"setWeekday"),Wi=e(function(){return be},"getWeekday"),Vi=e(function(i){Xt=i},"setWeekend"),He=e(function(i,a,l,c){if(!l.length||i.manualEndTime)return;let d;if(i.startTime instanceof Date)d=ht.default(i.startTime);else d=ht.default(i.startTime,a,!0);d=d.add(1,"d");let T;if(i.endTime instanceof Date)T=ht.default(i.endTime);else T=ht.default(i.endTime,a,!0);let[I,R]=Pi(d,T,a,l,c);i.endTime=I.toDate(),i.renderEndTime=R},"checkTaskDates"),Pi=e(function(i,a,l,c,d){let T=!1,I=null,R=a.add(1e4,"d");while(i<=a){if(!T)I=a.toDate();if(T=Ne(i,l,c,d),T){if(a=a.add(1,"d"),a>R)throw Error("Failed to find a valid date that was not excluded by `excludes` after 10,000 iterations.")}i=i.add(1,"d")}return[a,I]},"fixTaskDates"),Be=e(function(i,a){t.warn(`Gantt: the "${i}" statement references unknown task id(s): ${a.join(", ")}. Make sure the referenced tasks exist and declare an id. Milestones need both an id and a duration, e.g. "Milestone :milestone, m1, 2023-01-01, 0d".`)},"warnAboutUnknownTaskIds"),de=e(function(i,a,l){if(l=l.trim(),e((R)=>{let P=R.trim();return P==="x"||P==="X"},"isTimestampFormat")(a)&&/^\d+$/.test(l))return new Date(Number(l));let T=/^after\s+(?<ids>[\d\w- ]+)/.exec(l);if(T!==null){let R=null,P=[],tt=T.groups.ids.split(" ").filter((rt)=>rt!=="");for(let rt of tt){let N=_t(rt);if(N===void 0){P.push(rt);continue}if(!R||N.endTime>R.endTime)R=N}if(P.length>0)Be("after",P);if(R)return R.endTime;let G=new Date;return G.setHours(0,0,0,0),G}let I=ht.default(l,a.trim(),!0);if(I.isValid())return I.toDate();else{t.debug("Invalid date:"+l),t.debug("With date format:"+a.trim());let R=new Date(l);if(R===void 0||isNaN(R.getTime())||R.getFullYear()<-1e4||R.getFullYear()>1e4)throw Error("Invalid date:"+l);return R}},"getStartDate"),je=e(function(i){let a=/^(\d+(?:\.\d+)?)([Mdhmswy]|ms)$/.exec(i.trim());if(a!==null)return[Number.parseFloat(a[1]),a[2]];return[NaN,"ms"]},"parseDuration"),Ge=e(function(i,a,l,c=!1){l=l.trim();let T=/^until\s+(?<ids>[\d\w- ]+)/.exec(l);if(T!==null){let G=null,rt=[],N=T.groups.ids.split(" ").filter((W)=>W!=="");for(let W of N){let z=_t(W);if(z===void 0){rt.push(W);continue}if(!G||z.startTime<G.startTime)G=z}if(rt.length>0)Be("until",rt);if(G)return G.startTime;let H=new Date;return H.setHours(0,0,0,0),H}let I=ht.default(l,a.trim(),!0);if(I.isValid()){if(c)I=I.add(1,"d");return I.toDate()}let R=ht.default(i),[P,tt]=je(l);if(Number.isNaN(P))t.warn(`Gantt: "${l}" is neither a valid date for the "${a.trim()}" date format nor a valid duration (e.g. "3d"), so it is ignored and the task gets a zero duration. Milestones need a duration too, e.g. "Milestone :milestone, m1, 2023-01-01, 0d".`);else{let G=R.add(P,tt);if(G.isValid())R=G}return R.toDate()},"getEndDate"),Bt=0,Yt=e(function(i){if(i===void 0)return Bt=Bt+1,"task"+Bt;return i},"parseId"),zi=e(function(i,a){let l;if(a.substr(0,1)===":")l=a.substr(1,a.length);else l=a;let c=l.split(","),d={};xe(c,d,ze);for(let I=0;I<c.length;I++)c[I]=c[I].trim();let T="";switch(c.length){case 1:d.id=Yt(),d.startTime=i.endTime,T=c[0];break;case 2:d.id=Yt(),d.startTime=de(void 0,gt,c[0]),T=c[1];break;case 3:d.id=Yt(c[0]),d.startTime=de(void 0,gt,c[1]),T=c[2];break;default:}if(T)d.endTime=Ge(d.startTime,gt,T,Wt),d.manualEndTime=ht.default(T,"YYYY-MM-DD",!0).isValid(),He(d,gt,Lt,At);return d},"compileData"),Ri=e(function(i,a){let l;if(a.substr(0,1)===":")l=a.substr(1,a.length);else l=a;let c=l.split(","),d={};xe(c,d,ze);for(let T=0;T<c.length;T++)c[T]=c[T].trim();switch(c.length){case 1:d.id=Yt(),d.startTime={type:"prevTaskEnd",id:i},d.endTime={data:c[0]};break;case 2:d.id=Yt(),d.startTime={type:"getStartDate",startData:c[0]},d.endTime={data:c[1]};break;case 3:d.id=Yt(c[0]),d.startTime={type:"getStartDate",startData:c[1]},d.endTime={data:c[2]};break;default:}return d},"parseData"),fe,jt,dt=[],Xe={},Ni=e(function(i,a){let l={section:Ot,type:Ot,processed:!1,manualEndTime:!1,renderEndTime:null,raw:{data:a},task:i,classes:[]},c=Ri(jt,a);if(l.raw.startTime=c.startTime,l.raw.endTime=c.endTime,l.id=c.id,l.prevTaskId=jt,l.active=c.active,l.done=c.done,l.crit=c.crit,l.milestone=c.milestone,l.vert=c.vert,l.vert)l.order=-1;else l.order=ue,ue++;let d=dt.push(l);jt=l.id,Xe[l.id]=d-1},"addTask"),_t=e(function(i){let a=Xe[i];return dt[a]},"findTaskById"),Hi=e(function(i,a){let l={section:Ot,type:Ot,description:i,task:i,classes:[]},c=zi(fe,a);l.startTime=c.startTime,l.endTime=c.endTime,l.id=c.id,l.active=c.active,l.done=c.done,l.crit=c.crit,l.milestone=c.milestone,l.vert=c.vert,fe=l,Gt.push(l)},"addTaskOrg"),Ae=e(function(){let i=e(function(l){let c=dt[l],d="";switch(dt[l].raw.startTime.type){case"prevTaskEnd":{let T=_t(c.prevTaskId);c.startTime=T.endTime;break}case"getStartDate":if(d=de(void 0,gt,dt[l].raw.startTime.startData),d)dt[l].startTime=d;break}if(dt[l].startTime){if(dt[l].endTime=Ge(dt[l].startTime,gt,dt[l].raw.endTime.data,Wt),dt[l].endTime)dt[l].processed=!0,dt[l].manualEndTime=ht.default(dt[l].raw.endTime.data,"YYYY-MM-DD",!0).isValid(),He(dt[l],gt,Lt,At)}return dt[l].processed},"compileTask"),a=!0;for(let[l,c]of dt.entries())i(l),a=a&&c.processed;return a},"compileTasks"),ji=e(function(i,a){let l=a;if(r().securityLevel!=="loose")l=Fe.sanitizeUrl(a);i.split(",").forEach(function(c){if(_t(c)!==void 0)qe(c,()=>{window.open(l,"_self")}),ye.set(c,l)}),Ue(i,"clickable")},"setLink"),Ue=e(function(i,a){i.split(",").forEach(function(l){let c=_t(l);if(c!==void 0)c.classes.push(a)})},"setClass"),Gi=e(function(i,a,l){if(r().securityLevel!=="loose")return;if(a===void 0)return;let c=[];if(typeof l==="string"){c=l.split(/,(?=(?:(?:[^"]*"){2})*[^"]*$)/);for(let T=0;T<c.length;T++){let I=c[T].trim();if(I.startsWith('"')&&I.endsWith('"'))I=I.substr(1,I.length-2);c[T]=I}}if(c.length===0)c.push(i);if(_t(i)!==void 0)qe(i,()=>{C.runFunc(a,...c)})},"setClickFun"),qe=e(function(i,a){ve.push(function(){let l=Et?`${Et}-${i}`:i,c=document.querySelector(`[id="${l}"]`);if(c!==null)c.addEventListener("click",function(){a()})},function(){let l=Et?`${Et}-${i}`:i,c=document.querySelector(`[id="${l}-text"]`);if(c!==null)c.addEventListener("click",function(){a()})})},"pushFun"),Xi=e(function(i,a,l){i.split(",").forEach(function(c){Gi(c,a,l)}),Ue(i,"clickable")},"setClickEvent"),Ui=e(function(i){ve.forEach(function(a){a(i)})},"bindFunctions"),qi={getConfig:e(()=>r().gantt,"getConfig"),clear:li,setDateFormat:gi,getDateFormat:_i,enableInclusiveEndDates:pi,endDatesAreInclusive:vi,enableTopAxis:Ti,topAxisEnabled:bi,setAxisFormat:di,getAxisFormat:fi,setTickInterval:hi,getTickInterval:mi,setTodayMarker:ki,getTodayMarker:yi,setAccTitle:g,getAccTitle:A,setDiagramTitle:w,getDiagramTitle:b,setDiagramId:ui,setDisplayMode:xi,getDisplayMode:wi,setAccDescription:m,getAccDescription:v,addSection:Yi,getSections:$i,getTasks:Ai,addTask:Ni,findTaskById:_t,addTaskOrg:Hi,setIncludes:Di,getIncludes:Si,setExcludes:Ci,getExcludes:Ei,setClickEvent:Xi,setLink:ji,getLinks:Ii,bindFunctions:Ui,parseDuration:je,isInvalidDate:Ne,setWeekday:Fi,getWeekday:Wi,setWeekend:Vi};function xe(i,a,l){let c=!0;while(c)c=!1,l.forEach(function(d){let T="^\\s*"+d+"\\s*$",I=new RegExp(T);if(i[0].match(I))a[d]=!0,i.shift(1),c=!0})}e(xe,"getTaskTags");It.default.extend(Ze.default);var Zi=e(function(){t.debug("Something is calling, setConf, remove the call")},"setConf"),Le={monday:Ut,tuesday:ei,wednesday:ti,thursday:mt,friday:ri,saturday:ni,sunday:xt},Qi=e((i,a)=>{let l=[...i].map(()=>-1/0),c=[...i].sort((T,I)=>T.startTime-I.startTime||T.order-I.order),d=0;for(let T of c)for(let I=0;I<l.length;I++)if(T.startTime>=l[I]){if(l[I]=T.endTime,T.order=I+a,I>d)d=I;break}return d},"getMaxIntersections"),bt,ce=1e4,Ki=e(function(i,a,l,c){let d=r().gantt;c.db.setDiagramId(a);let T=r().securityLevel,I;if(T==="sandbox")I=s("#i"+a);let R=T==="sandbox"?s(I.nodes()[0].contentDocument.body):s("body"),P=T==="sandbox"?I.nodes()[0].contentDocument:document,tt=P.getElementById(a);if(bt=tt.parentElement.offsetWidth,bt===void 0)bt=1200;if(d.useWidth!==void 0)bt=d.useWidth;let G=c.db.getTasks(),rt=G.filter((D)=>!D.vert),N=[];for(let D of rt)N.push(D.type);N=Q(N);let H={},W=2*d.topPadding;if(c.db.getDisplayMode()==="compact"||d.displayMode==="compact"){let D={};for(let Y of rt)if(D[Y.section]===void 0)D[Y.section]=[Y];else D[Y.section].push(Y);let F=0;for(let Y of Object.keys(D)){let O=Qi(D[Y],F)+1;F+=O,W+=O*(d.barHeight+d.barGap),H[Y]=O}}else{W+=rt.length*(d.barHeight+d.barGap);for(let D of N)H[D]=rt.filter((F)=>F.type===D).length}tt.setAttribute("viewBox","0 0 "+bt+" "+W);let z=R.select(`[id="${a}"]`),V=Oi().domain([Bi(G,function(D){return D.startTime}),Li(G,function(D){return D.endTime})]).rangeRound([0,bt-d.leftPadding-d.rightPadding]);function K(D,F){let Y=D.startTime,O=F.startTime,f=0;if(Y>O)f=1;else if(Y<O)f=-1;return f}e(K,"taskCompare"),G.sort(K),ot(G,bt,W),S(z,W,bt,d.useMaxWidth),z.append("text").text(c.db.getDiagramTitle()).attr("x",bt/2).attr("y",d.titleTopMargin).attr("class","titleText");function ot(D,F,Y){let O=d.barHeight,f=O+d.barGap,{topPadding:E,leftPadding:_}=d,y=Ke().domain([0,N.length]).range(["#00B9FA","#F95002"]).interpolate(Mi);Z(f,E,_,F,Y,D,c.db.getExcludes(),c.db.getIncludes()),x(_,E,F,Y),ct(D,f,E,_,O,y,F,Y),B(f,E,_,O,y),J(_,E,F,Y)}e(ot,"makeGantt");function ct(D,F,Y,O,f,E,_){D.sort((h,j)=>h.vert===j.vert?0:h.vert?1:-1);let y=D.filter((h)=>!h.vert),o=[...new Set(y.map((h)=>h.order))].map((h)=>y.find((j)=>j.order===h));z.append("g").selectAll("rect").data(o).enter().append("rect").attr("x",0).attr("y",function(h,j){return j=h.order,j*F+Y-2}).attr("width",function(){return _-d.rightPadding/2}).attr("height",F).attr("class",function(h){for(let[j,q]of N.entries())if(h.type===q)return"section section"+j%d.numberSectionStyles;return"section section0"}).enter();let U=z.append("g").selectAll("rect").data(D).enter(),k=c.db.getLinks();if(U.append("rect").attr("id",function(h){return a+"-"+h.id}).attr("rx",3).attr("ry",3).attr("x",function(h){if(h.milestone)return V(h.startTime)+O+0.5*(V(h.endTime)-V(h.startTime))-0.5*f;return V(h.startTime)+O}).attr("y",function(h,j){if(j=h.order,h.vert)return d.gridLineStartPadding;return j*F+Y}).attr("width",function(h){if(h.milestone)return f;if(h.vert)return 0.08*f;return V(h.renderEndTime||h.endTime)-V(h.startTime)}).attr("height",function(h){if(h.vert)return y.length*(d.barHeight+d.barGap)+d.barHeight*2;return f}).attr("transform-origin",function(h,j){return j=h.order,(V(h.startTime)+O+0.5*(V(h.endTime)-V(h.startTime))).toString()+"px "+(j*F+Y+0.5*f).toString()+"px"}).attr("class",function(h){let q="";if(h.classes.length>0)q=h.classes.join(" ");let st=0;for(let[it,nt]of N.entries())if(h.type===nt)st=it%d.numberSectionStyles;let at="";if(h.active)if(h.crit)at+=" activeCrit";else at=" active";else if(h.done)if(h.crit)at=" doneCrit";else at=" done";else if(h.crit)at+=" crit";if(at.length===0)at=" task";if(h.milestone)at=" milestone "+at;if(h.vert)at=" vert "+at;return at+=st,at+=" "+q,"task"+at}),U.append("text").attr("id",function(h){return a+"-"+h.id+"-text"}).text(function(h){return h.task}).attr("font-size",d.fontSize).attr("x",function(h){let j=V(h.startTime),q=V(h.renderEndTime||h.endTime);if(h.milestone)j+=0.5*(V(h.endTime)-V(h.startTime))-0.5*f,q=j+f;if(h.vert)return V(h.startTime)+O;let st=this.getBBox().width;if(st>q-j)if(q+st+1.5*d.leftPadding>_)return j+O-5;else return q+O+5;else return(q-j)/2+j+O}).attr("y",function(h,j){if(h.vert)return d.gridLineStartPadding+y.length*(d.barHeight+d.barGap)+60;return j=h.order,j*F+d.barHeight/2+(d.fontSize/2-2)+Y}).attr("text-height",f).attr("class",function(h){let j=V(h.startTime),q=V(h.endTime);if(h.milestone)q=j+f;let st=this.getBBox().width,at="";if(h.classes.length>0)at=h.classes.join(" ");let it=0;for(let[pt,vt]of N.entries())if(h.type===vt)it=pt%d.numberSectionStyles;let nt="";if(h.active)if(h.crit)nt="activeCritText"+it;else nt="activeText"+it;if(h.done)if(h.crit)nt=nt+" doneCritText"+it;else nt=nt+" doneText"+it;else if(h.crit)nt=nt+" critText"+it;if(h.milestone)nt+=" milestoneText";if(h.vert)nt+=" vertText";if(st>q-j)if(q+st+1.5*d.leftPadding>_)return at+" taskTextOutsideLeft taskTextOutside"+it+" "+nt;else return at+" taskTextOutsideRight taskTextOutside"+it+" "+nt+" width-"+st;else return at+" taskText taskText"+it+" "+nt+" width-"+st}),r().securityLevel==="sandbox"){let h;h=s("#i"+a);let j=h.nodes()[0].contentDocument;U.filter(function(q){return k.has(q.id)}).each(function(q){var st=j.querySelector("#"+CSS.escape(a+"-"+q.id)),at=j.querySelector("#"+CSS.escape(a+"-"+q.id+"-text"));let it=st.parentNode;var nt=j.createElement("a");nt.setAttribute("xlink:href",k.get(q.id)),nt.setAttribute("target","_top"),it.appendChild(nt),nt.appendChild(st),nt.appendChild(at)})}}e(ct,"drawRects");function Z(D,F,Y,O,f,E,_,y){if(_.length===0&&y.length===0)return;let X,o;for(let{startTime:q,endTime:st}of E){if(X===void 0||q<X)X=q;if(o===void 0||st>o)o=st}if(!X||!o)return;if(It.default(o).diff(It.default(X),"year")>5){t.warn("The difference between the min and max time is more than 5 years. This will cause performance issues. Skipping drawing exclude days.");return}let U=c.db.getDateFormat(),k=[],lt=null,h=It.default(X);while(h.valueOf()<=o){if(c.db.isInvalidDate(h,U,_,y))if(!lt)lt={start:h,end:h};else lt.end=h;else if(lt)k.push(lt),lt=null;h=h.add(1,"d")}z.append("g").selectAll("rect").data(k).enter().append("rect").attr("id",(q)=>a+"-exclude-"+q.start.format("YYYY-MM-DD")).attr("x",(q)=>V(q.start.startOf("day"))+Y).attr("y",d.gridLineStartPadding).attr("width",(q)=>V(q.end.endOf("day"))-V(q.start.startOf("day"))).attr("height",f-F-d.gridLineStartPadding).attr("transform-origin",function(q,st){return(V(q.start)+Y+0.5*(V(q.end)-V(q.start))).toString()+"px "+(st*D+0.5*f).toString()+"px"}).attr("class","exclude-range")}e(Z,"drawExcludeDays");function L(D,F,Y,O){if(Y<=0||D>F)return 1/0;let f=F-D,E=It.default.duration({[O??"day"]:Y}).asMilliseconds();if(E<=0)return 1/0;return Math.ceil(f/E)}e(L,"getEstimatedTickCount");function x(D,F,Y,O){let f=c.db.getDateFormat(),E=c.db.getAxisFormat(),_;if(E)_=E;else if(f==="D")_="%d";else _=d.axisFormat??"%Y-%m-%d";let y=Ce(V).tickSize(-O+F+d.gridLineStartPadding).tickFormat(rr(_)),o=/^([1-9]\d*)(millisecond|second|minute|hour|day|week|month)$/.exec(c.db.getTickInterval()||d.tickInterval);if(o!==null){let U=parseInt(o[1],10);if(isNaN(U)||U<=0)t.warn(`Invalid tick interval value: "${o[1]}". Skipping custom tick interval.`);else{let k=o[2],lt=c.db.getWeekday()||d.weekday,h=V.domain(),j=h[0],q=h[1],st=L(j,q,U,k);if(st>ce)t.warn(`The tick interval "${U}${k}" would generate ${st} ticks, which exceeds the maximum allowed (${ce}). This may indicate an invalid date or time range. Skipping custom tick interval.`);else switch(k){case"millisecond":y.ticks(Pt.every(U));break;case"second":y.ticks(We.every(U));break;case"minute":y.ticks(Ft.every(U));break;case"hour":y.ticks($t.every(U));break;case"day":y.ticks(et.every(U));break;case"week":y.ticks(Le[lt].every(U));break;case"month":y.ticks(Ht.every(U));break}}}if(z.append("g").attr("class","grid").attr("transform","translate("+D+", "+(O-50)+")").call(y).selectAll("text").style("text-anchor","middle").attr("fill","#000").attr("stroke","none").attr("font-size",10).attr("dy","1em"),c.db.topAxisEnabled()||d.topAxis){let U=Se(V).tickSize(-O+F+d.gridLineStartPadding).tickFormat(rr(_));if(o!==null){let k=parseInt(o[1],10);if(isNaN(k)||k<=0)t.warn(`Invalid tick interval value: "${o[1]}". Skipping custom tick interval.`);else{let lt=o[2],h=c.db.getWeekday()||d.weekday,j=V.domain(),q=j[0],st=j[1];if(L(q,st,k,lt)<=ce)switch(lt){case"millisecond":U.ticks(Pt.every(k));break;case"second":U.ticks(We.every(k));break;case"minute":U.ticks(Ft.every(k));break;case"hour":U.ticks($t.every(k));break;case"day":U.ticks(et.every(k));break;case"week":U.ticks(Le[h].every(k));break;case"month":U.ticks(Ht.every(k));break}}}z.append("g").attr("class","grid").attr("transform","translate("+D+", "+F+")").call(U).selectAll("text").style("text-anchor","middle").attr("fill","#000").attr("stroke","none").attr("font-size",10)}}e(x,"makeGrid");function B(D,F){let Y=0,O=Object.keys(H).map((f)=>[f,H[f]]);z.append("g").selectAll("text").data(O).enter().append(function(f){let E=f[0].split(u.lineBreakRegex),_=-(E.length-1)/2,y=P.createElementNS("http://www.w3.org/2000/svg","text");y.setAttribute("dy",_+"em");for(let[X,o]of E.entries()){let U=P.createElementNS("http://www.w3.org/2000/svg","tspan");if(U.setAttribute("alignment-baseline","central"),U.setAttribute("x","10"),X>0)U.setAttribute("dy","1em");U.textContent=o,y.appendChild(U)}return y}).attr("x",10).attr("y",function(f,E){if(E>0)for(let _=0;_<E;_++)return Y+=O[E-1][1],f[1]*D/2+Y*D+F;else return f[1]*D/2+F}).attr("font-size",d.sectionFontSize).attr("class",function(f){for(let[E,_]of N.entries())if(f[0]===_)return"sectionTitle sectionTitle"+E%d.numberSectionStyles;return"sectionTitle"})}e(B,"vertLabels");function J(D,F,Y,O){let f=c.db.getTodayMarker();if(f==="off")return;let E=z.append("g").attr("class","today"),_=new Date,y=E.append("line");if(y.attr("x1",V(_)+D).attr("x2",V(_)+D).attr("y1",d.titleTopMargin).attr("y2",O-d.titleTopMargin).attr("class","today"),f!=="")y.attr("style",f.replace(/,/g,";"))}e(J,"drawToday");function Q(D){let F={},Y=[];for(let O=0,f=D.length;O<f;++O)if(!Object.prototype.hasOwnProperty.call(F,D[O]))F[D[O]]=!0,Y.push(D[O]);return Y}e(Q,"checkUnique")},"draw"),Ji={setConf:Zi,draw:Ki},tn=e((i)=>`
  .mermaid-main-font {
        font-family: ${i.fontFamily};
  }

  .exclude-range {
    fill: ${i.excludeBkgColor};
  }

  .section {
    stroke: none;
    opacity: 0.2;
  }

  .section0 {
    fill: ${i.sectionBkgColor};
  }

  .section2 {
    fill: ${i.sectionBkgColor2};
  }

  .section1,
  .section3 {
    fill: ${i.altSectionBkgColor};
    opacity: 0.2;
  }

  .sectionTitle0 {
    fill: ${i.titleColor};
  }

  .sectionTitle1 {
    fill: ${i.titleColor};
  }

  .sectionTitle2 {
    fill: ${i.titleColor};
  }

  .sectionTitle3 {
    fill: ${i.titleColor};
  }

  .sectionTitle {
    text-anchor: start;
    font-family: ${i.fontFamily};
  }


  /* Grid and axis */

  .grid .tick {
    stroke: ${i.gridColor};
    opacity: 0.8;
    shape-rendering: crispEdges;
  }

  .grid .tick text {
    font-family: ${i.fontFamily};
    fill: ${i.textColor};
  }

  .grid path {
    stroke-width: 0;
  }


  /* Today line */

  .today {
    fill: none;
    stroke: ${i.todayLineColor};
    stroke-width: 2px;
  }


  /* Task styling */

  /* Default task */

  .task {
    stroke-width: 2;
  }

  .taskText {
    text-anchor: middle;
    font-family: ${i.fontFamily};
  }

  .taskTextOutsideRight {
    fill: ${i.taskTextDarkColor};
    text-anchor: start;
    font-family: ${i.fontFamily};
  }

  .taskTextOutsideLeft {
    fill: ${i.taskTextDarkColor};
    text-anchor: end;
  }


  /* Special case clickable */

  .task.clickable {
    cursor: pointer;
  }

  .taskText.clickable {
    cursor: pointer;
    fill: ${i.taskTextClickableColor} !important;
    font-weight: bold;
  }

  .taskTextOutsideLeft.clickable {
    cursor: pointer;
    fill: ${i.taskTextClickableColor} !important;
    font-weight: bold;
  }

  .taskTextOutsideRight.clickable {
    cursor: pointer;
    fill: ${i.taskTextClickableColor} !important;
    font-weight: bold;
  }


  /* Specific task settings for the sections*/

  .taskText0,
  .taskText1,
  .taskText2,
  .taskText3 {
    fill: ${i.taskTextColor};
  }

  .task0,
  .task1,
  .task2,
  .task3 {
    fill: ${i.taskBkgColor};
    stroke: ${i.taskBorderColor};
  }

  .taskTextOutside0,
  .taskTextOutside2
  {
    fill: ${i.taskTextOutsideColor};
  }

  .taskTextOutside1,
  .taskTextOutside3 {
    fill: ${i.taskTextOutsideColor};
  }


  /* Active task */

  .active0,
  .active1,
  .active2,
  .active3 {
    fill: ${i.activeTaskBkgColor};
    stroke: ${i.activeTaskBorderColor};
  }

  .activeText0,
  .activeText1,
  .activeText2,
  .activeText3 {
    fill: ${i.taskTextDarkColor} !important;
  }


  /* Completed task */

  .done0,
  .done1,
  .done2,
  .done3 {
    stroke: ${i.doneTaskBorderColor};
    fill: ${i.doneTaskBkgColor};
    stroke-width: 2;
  }

  .doneText0,
  .doneText1,
  .doneText2,
  .doneText3 {
    fill: ${i.taskTextDarkColor} !important;
  }

  /* Done task text displayed outside the bar sits against the diagram background,
     not against the done-task bar, so it must use the outside/contrast color. */
  .doneText0.taskTextOutsideLeft,
  .doneText0.taskTextOutsideRight,
  .doneText1.taskTextOutsideLeft,
  .doneText1.taskTextOutsideRight,
  .doneText2.taskTextOutsideLeft,
  .doneText2.taskTextOutsideRight,
  .doneText3.taskTextOutsideLeft,
  .doneText3.taskTextOutsideRight {
    fill: ${i.taskTextOutsideColor} !important;
  }


  /* Tasks on the critical line */

  .crit0,
  .crit1,
  .crit2,
  .crit3 {
    stroke: ${i.critBorderColor};
    fill: ${i.critBkgColor};
    stroke-width: 2;
  }

  .activeCrit0,
  .activeCrit1,
  .activeCrit2,
  .activeCrit3 {
    stroke: ${i.critBorderColor};
    fill: ${i.activeTaskBkgColor};
    stroke-width: 2;
  }

  .doneCrit0,
  .doneCrit1,
  .doneCrit2,
  .doneCrit3 {
    stroke: ${i.critBorderColor};
    fill: ${i.doneTaskBkgColor};
    stroke-width: 2;
    cursor: pointer;
    shape-rendering: crispEdges;
  }

  .milestone {
    transform: rotate(45deg) scale(0.8,0.8);
  }

  .milestoneText {
    font-style: italic;
  }
  .doneCritText0,
  .doneCritText1,
  .doneCritText2,
  .doneCritText3 {
    fill: ${i.taskTextDarkColor} !important;
  }

  /* Done-crit task text outside the bar — same reasoning as doneText above. */
  .doneCritText0.taskTextOutsideLeft,
  .doneCritText0.taskTextOutsideRight,
  .doneCritText1.taskTextOutsideLeft,
  .doneCritText1.taskTextOutsideRight,
  .doneCritText2.taskTextOutsideLeft,
  .doneCritText2.taskTextOutsideRight,
  .doneCritText3.taskTextOutsideLeft,
  .doneCritText3.taskTextOutsideRight {
    fill: ${i.taskTextOutsideColor} !important;
  }

  .vert {
    stroke: ${i.vertLineColor};
  }

  .vertText {
    font-size: 15px;
    text-anchor: middle;
    fill: ${i.vertLineColor} !important;
  }

  .activeCritText0,
  .activeCritText1,
  .activeCritText2,
  .activeCritText3 {
    fill: ${i.taskTextDarkColor} !important;
  }

  .titleText {
    text-anchor: middle;
    font-size: 18px;
    fill: ${i.titleColor||i.textColor};
    font-family: ${i.fontFamily};
  }
`,"getStyles"),en=tn,dn={parser:ci,db:qi,renderer:Ji,styles:en};export{dn as diagram};
