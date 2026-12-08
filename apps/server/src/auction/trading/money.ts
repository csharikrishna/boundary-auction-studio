/** Game-agnostic, integer-unit money movement. No cricket or transport dependencies. */
export interface CashAccount {
  purseLakh: number;
  spentLakh: number;
  tradeNetLakh?: number;
}
export function planCashMovement(payer:CashAccount,recipient:CashAccount,amount:number){
  if(payer===recipient)throw new Error("Cash accounts must be distinct.");
  if(!Number.isSafeInteger(amount)||amount<0)throw new Error("Invalid cash amount.");
  const values=[payer.purseLakh,payer.spentLakh,payer.tradeNetLakh??0,recipient.purseLakh,recipient.spentLakh,recipient.tradeNetLakh??0];
  if(values.some(v=>!Number.isSafeInteger(v))||payer.purseLakh<amount||recipient.purseLakh<0)throw new Error("Invalid account balance or insufficient cash.");
  const debit={purseLakh:payer.purseLakh-amount,spentLakh:payer.spentLakh+amount,tradeNetLakh:(payer.tradeNetLakh??0)-amount};
  const credit={purseLakh:recipient.purseLakh+amount,spentLakh:recipient.spentLakh-amount,tradeNetLakh:(recipient.tradeNetLakh??0)+amount};
  if([...Object.values(debit),...Object.values(credit)].some(v=>!Number.isSafeInteger(v)))throw new Error("Cash account overflow.");
  return {debit,credit};
}
export function applyCashMovement(payer:CashAccount,recipient:CashAccount,plan:ReturnType<typeof planCashMovement>){
  Object.assign(payer,plan.debit);Object.assign(recipient,plan.credit);
}
