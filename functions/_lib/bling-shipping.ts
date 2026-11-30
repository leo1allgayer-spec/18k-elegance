/** IDs logísticos 03298/03220 are mapped to the shop's Correios services in Bling. */
export function blingShipping(method:string,address:Record<string,any>){
 if(method!=='correios')return {};
 const code=address.service_code;
 if(!['03298','03220'].includes(code))throw new Error('Serviço dos Correios ausente ou sem vínculo no Bling. Confira o frete do pedido.');
 const box=address.shipping_package;
 if(!box||!Number.isFinite(box.weight)||box.weight<=0||box.weight>30000)throw new Error('Peso do pacote ausente ou inválido. Confira o frete do pedido.');
 return {fretePorConta:0,quantidadeVolumes:1,pesoBruto:box.weight/1000,volumes:[{servico:code}]};
}
