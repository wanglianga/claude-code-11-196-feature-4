const address=new URL(location.href);
const edition=address.searchParams.get('revision')==='R7'?'R7':'R8';
const entry=address.searchParams.get('entry')==='qr'?'活动二维码':'自助屏';
const id=address.searchParams.get('entry')==='qr'?'mobile':'panel';
const [verified,front]=await Promise.all([
  Promise.all(['common',id].map(name=>fetch('./published/'+edition+'/'+name+'.json').then(answer=>answer.json()))),
  import('./published/'+edition+'/front.js')
]);
document.getElementById('revision').textContent=edition+' · '+entry;
document.getElementById('display').textContent=[front.publicTitle('demo'),...verified.map(item=>item.label)].join(' · ');
