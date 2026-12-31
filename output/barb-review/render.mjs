import {openBrowser,BROWSER_DEVICES} from "../../scripts/built-site.ts";
import {fileURLToPath} from 'node:url';
const dir=fileURLToPath(new URL('.',import.meta.url));
const when=process.argv[2] || 'after';
const base=when==='before';
const browser=await openBrowser();
try {
 for(const profile of ['phone','desktop','compact']) {
 const screen=profile==='compact'? {...BROWSER_DEVICES.phone.screen,viewport:{width:320,height:568}} : BROWSER_DEVICES[profile].screen;
 const page=await browser.newPage(screen);
 page.on('pageerror',err=>console.log('error',err));
 await page.goto('http://127.0.0.1:'+(base?5282:5281)+'/demo.html');
 await page.waitForSelector('[data-shell=ready] :is(.timebar,.weekline)');
 const settle=async()=>{await page.evaluate(async()=>{await document.fonts.ready;for(let i=0;i<8;i++)await new Promise(requestAnimationFrame)});};
 async function scene(theme,layer,flow=false,numbers=false,unit='km/h'){
 await page.evaluate(({theme,layer,flow,numbers,unit})=>{
 const app=window.windmark;
 app.reset({t:13,still:true,showsNames:false,theme,map:{marks:true,flow,layer,numbers,wind:true,meeting:false}});
 app.S.units={...app.S.units,wind:unit};
 app.render();
 },{theme,layer,flow,numbers,unit});
 await settle();
 if(!base){await page.evaluate(()=>windmark.act('drawn:speeds'));await page.waitForFunction(()=>windmark.S.map.speeds);await settle()}
 }
 const capture=async name=>{await settle();await page.screenshot({path:dir+name+'-'+when+'.png',scale:'css'});};
 await scene('stone','top',profile==='desktop');
 await page.waitForLoadState('networkidle');
 if(profile!=='compact'){await capture(profile+'-top');}
 if(profile!=='desktop'){
 await page.evaluate(()=>windmark.act('layers'));
 await page.waitForSelector('[data-act="drawn:marks"]');
 await page.locator('[data-act="drawn:marks"]').scrollIntoViewIfNeeded();
 await capture(profile+'-layers');
 console.log(profile,await page.evaluate(()=>Array.from(document.querySelectorAll('[data-act^="drawn:"]'), e=>[e.innerText,e.getAttribute('aria-pressed'),e.clientWidth,e.scrollWidth,e.getBoundingClientRect().right])));
 if(!base){await page.locator('[data-act="drawn:speeds"]').click();await page.waitForFunction(()=>!windmark.S.map.speeds);await page.locator('[data-act="drawn:speeds"]').click();await page.waitForFunction(()=>windmark.S.map.speeds);}
 }
 if(profile==='phone'){
 await scene('slate','call',true,false,'mph');await capture('phone-night');
 await scene('stone','call',false,false,'m/s');await capture('phone-light');
 await scene('stone','top',false,true);await capture('phone-both');
 }
 if(profile==='desktop'){await scene('slate','speed',true,false,'mph');await capture('desktop-wind');}
 await page.close();
 }
}finally{await browser.close();}
