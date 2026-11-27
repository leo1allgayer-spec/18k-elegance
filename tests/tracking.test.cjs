const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

test('tracking prefills account code, rejects invalid input and offers official Correios lookup without exposing customer data',async()=>{
  const input={value:'',focus(){},select(){}};
  const feedback={children:[],replaceChildren(){this.children=[];this.textContent='';},append(...children){this.children.push(...children);}};
  let submit;
  const form={querySelector:s=>s==='#tracking-code'?input:feedback,addEventListener:(_event,fn)=>submit=fn};
  const document={querySelector:()=>form,createElement:tag=>({tag,addEventListener(_event,fn){this.click=fn;}}),createTextNode:text=>text};
  let copied;
  const source=fs.readFileSync('script.js','utf8');
  const block=source.slice(source.indexOf('const trackingForm ='),source.indexOf("document.addEventListener('click'",source.indexOf('const trackingForm =')));
  vm.runInNewContext(block,{document,window:{location:{search:'?codigo=oy917645490br'}},URLSearchParams,navigator:{clipboard:{writeText:async text=>copied=text}}});
  assert.equal(input.value,'oy917645490br');
  submit({preventDefault(){}});
  assert.equal(input.value,'OY917645490BR');
  const link=feedback.children.find(x=>x.tag==='a');
  assert.equal(link.href,'https://rastreamento.correios.com.br/app/');
  assert.equal(link.rel,'noopener noreferrer');
  await feedback.children.find(x=>x.tag==='button').click();
  assert.equal(copied,'OY917645490BR');
  input.value='<script>alert(1)</script>';submit({preventDefault(){}});
  assert.equal(feedback.children.length,0);assert.match(feedback.textContent,/Informe o código/);
  assert.doesNotMatch(fs.readFileSync('rastreamento.html','utf8'),/simulação visual|será conectado/);
});
