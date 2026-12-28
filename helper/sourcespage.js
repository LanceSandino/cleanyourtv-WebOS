// The phone page "Add a source" (sources.js serves it while the TV shows its address): a setup code is too long for a remote.
// Plain script for iOS Safari and Android Chrome, in the phone's language (i18n.js).
const web = require('./web'),
  i18n = require('./i18n');

const PHONE_JS = `var code='',$=function(i){return document.getElementById(i)};
function api(p,b){return new Promise(function(ok,no){var x=new XMLHttpRequest();x.open(b===undefined?'GET':'POST','/api/'+p);x.setRequestHeader('x-code',code);
 x.onload=function(){var j={};try{j=JSON.parse(x.responseText)}catch(e){}if(x.status===403){showLogin(t('Wrong code.'));no(j)}else ok(j)};x.onerror=function(){no({error:t('The TV did not answer. Is the phone on the same Wi-Fi?')})};
 x.send(b===undefined?null:JSON.stringify(b))})}
function msg(s,e){$('msg').innerHTML=s?'<p class="m'+(e?' e':'')+'"></p>':'';if(s)$('msg').firstChild.textContent=s}
function showLogin(s){$('login').className='';$('main').className='hide';$('sum').textContent=s||''}
function state(){return api('state').then(function(s){$('login').className='hide';$('main').className='';$('sum').textContent='';
 var l=$('list');l.innerHTML='';(s.sources||[]).forEach(function(x){var p=document.createElement('p');p.textContent=x.name+' \\u00B7 '+x.host;l.appendChild(p)})})}
$('add').onclick=function(){msg(t('Checking the source…'));api('add',{code:$('src').value}).then(function(r){if(r.error)return msg(t(r.error),1);$('src').value='';msg(t('Added. Go back to the TV.'));state()},function(e){msg(e.error,1)})};
$('go').onclick=function(){code=$('code').value.trim();state().catch(function(){})};
code=(location.hash||'').slice(1);if(/^\\d{6}$/.test(code))state().catch(function(){});else showLogin();
`;
function page(lang) {
  const T = s => web.esc(i18n.tr(lang, s));
  return (
    `<!doctype html><html lang=${lang}><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>${T('Add a source')}</title>
<style>*{box-sizing:border-box}body{font:17px -apple-system,system-ui,sans-serif;background:#0d0e12;color:#eee;margin:0;padding:20px 16px 60px;max-width:640px;margin:0 auto}
h1{font-size:26px;margin:4px 0}p{color:#aaa;margin:6px 0}.m{padding:12px 14px;border-radius:12px;background:#1d2a1f;margin:12px 0}.m.e{background:#3a1717}.w{color:#f0c36d}
button,input,textarea{font:inherit;display:block;width:100%;padding:14px;border-radius:12px;border:1px solid #333;background:#1a1b21;color:#eee;margin:8px 0}
button{text-align:center}button.p{background:#f5f6f8;color:#111;font-weight:600;border:0}textarea{font:13px ui-monospace,Menlo,monospace;min-height:120px;word-break:break-all}.hide{display:none}</style>
<h1>${T('Add a source')}</h1><p id=sum>${T('Connecting to the TV…')}</p>
<div id=login class=hide><p>${T('Enter the code shown on the TV.')}</p><input id=code inputmode=numeric autocomplete=one-time-code><button class=p id=go>${T('Continue')}</button></div>
<div id=main class=hide><p class=w>${T('What is installed from a source runs with full control of the TV (as root). Add only sources of people you trust.')}</p>
<div id=msg></div><p>${T('The address of the source, or its setup code:')}</p><textarea id=src spellcheck=false autocapitalize=off autocomplete=off></textarea>
<button class=p id=add>${T('Add')}</button><div id=list></div></div>
` +
    i18n.script(lang, PHONE_JS) +
    '<script>' +
    PHONE_JS +
    '</script></html>'
  );
}

module.exports = { page };
