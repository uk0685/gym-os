const $ = id => document.getElementById(id);
let membersCache = [];
const money = n => "\u20B9" + Number(n || 0).toLocaleString("en-IN", {maximumFractionDigits:0});
const dateOnly = value => value ? String(value).slice(0,10) : "";
const dateFmt = value => {
 const date = dateOnly(value);
 if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date)) return "-";
 return new Date(date + "T00:00:00").toLocaleDateString("en-IN",{day:"2-digit",month:"short",year:"numeric"});
};
const PLAN_MONTHS = {"1 month":1,"3 months":3,"6 months":6,"Annual":12};
const PLAN_PRICES = {"1 month":1000,"3 months":2200,"6 months":5000,"Annual":10000};

function syncPlanPicker(){
 const select=$("plan"),value=$("planPickerValue"),menu=$("planPickerMenu");
 if(!select||!value||!menu)return;
 const plan=select.value;
 value.textContent=plan+" - "+money(PLAN_PRICES[plan]||0);
 menu.querySelectorAll("[data-plan-option]").forEach(button=>{
  const active=button.dataset.planOption===plan;
  button.classList.toggle("selected",active);
  button.setAttribute("aria-pressed",active?"true":"false");
 });
}
function updatePlanPrice(){
 const fee=Number(PLAN_PRICES[$("plan").value]||0);
 $("fee").value=fee;
 const editing=!!$("memberId").value;
 let paid=Math.max(0,Number($("initial_paid").value||0));
 if(!editing&&paid>fee){paid=fee;$("initial_paid").value=fee;}
 updatePaymentPreview({paidAmount:paid});
 syncPlanPicker();
}
function setupPlanPicker(){
 const select=$("plan");
 if(!select||select.dataset.planPickerReady==="true")return;
 const oldLabel=select.closest("label");
 if(!oldLabel||!oldLabel.parentNode)return;
 const parent=oldLabel.parentNode;
 const field=document.createElement("div");
 field.className="plan-field";
 const caption=document.createElement("label");
 caption.htmlFor="planPickerButton";
 caption.textContent="Membership plan";
 const picker=document.createElement("div");
 picker.className="plan-picker";
 const trigger=document.createElement("button");
 trigger.type="button";
 trigger.className="plan-picker-trigger";
 trigger.id="planPickerButton";
 trigger.setAttribute("aria-haspopup","true");
 trigger.setAttribute("aria-expanded","false");
 trigger.setAttribute("aria-controls","planPickerMenu");
 const value=document.createElement("span");
 value.id="planPickerValue";
 const chevron=document.createElement("span");
 chevron.className="plan-picker-chevron";
 chevron.setAttribute("aria-hidden","true");
 chevron.textContent="v";
 trigger.append(value,chevron);
 const menu=document.createElement("div");
 menu.className="plan-picker-menu hidden";
 menu.id="planPickerMenu";
 menu.setAttribute("role","group");
 menu.setAttribute("aria-label","Membership plans");
 Array.from(select.options).forEach(option=>{
  const button=document.createElement("button");
  button.type="button";
  button.className="plan-option";
  button.dataset.planOption=option.value;
  const planName=document.createElement("span");
  planName.textContent=option.textContent.trim();
  const price=document.createElement("b");
  price.textContent=money(PLAN_PRICES[option.value]||0);
  button.append(planName,price);
  menu.appendChild(button);
 });
 parent.insertBefore(field,oldLabel);
 field.append(caption,select,picker);
 picker.append(trigger,menu);
 oldLabel.remove();
 select.classList.add("plan-native-select");
 select.setAttribute("aria-hidden","true");
 select.tabIndex=-1;
 select.dataset.planPickerReady="true";
 trigger.addEventListener("click",()=>{
  const opening=menu.classList.contains("hidden");
  menu.classList.toggle("hidden",!opening);
  trigger.setAttribute("aria-expanded",opening?"true":"false");
 });
 menu.addEventListener("click",event=>{
  const button=event.target.closest("[data-plan-option]");
  if(!button)return;
  select.value=button.dataset.planOption;
  menu.classList.add("hidden");
  trigger.setAttribute("aria-expanded","false");
  select.dispatchEvent(new Event("change",{bubbles:true}));
 });
 document.addEventListener("click",event=>{
  if(!event.target.closest(".plan-picker")){
   menu.classList.add("hidden");
   trigger.setAttribute("aria-expanded","false");
  }
 });
 document.addEventListener("keydown",event=>{
  if(event.key==="Escape"){
   menu.classList.add("hidden");
   trigger.setAttribute("aria-expanded","false");
  }
 });
 syncPlanPicker();
}function calculateEndDate(startDate, plan){
 if(!startDate || !PLAN_MONTHS[plan]) return "";
 const [year,month,day]=startDate.split("-").map(Number);
 const targetMonthIndex=(month-1)+PLAN_MONTHS[plan];
 const targetYear=year+Math.floor(targetMonthIndex/12);
 const targetMonth=targetMonthIndex%12;
 const lastDay=new Date(Date.UTC(targetYear,targetMonth+1,0)).getUTCDate();
 return `${targetYear}-${String(targetMonth+1).padStart(2,"0")}-${String(Math.min(day,lastDay)).padStart(2,"0")}`;
}
function normalizeIndianPhone(phone){
 let digits=String(phone||"").replace(/\D/g,"");
 if(digits.startsWith("91") && digits.length===12) digits=digits.slice(2);
 return digits;
}
function updateEndDate(){ $("end_date").value=calculateEndDate($("start_date").value,$("plan").value); }
function updatePaymentPreview(existingMember=null){
 const fee=Math.max(0,Number($("fee").value||0));
 const paid=Math.max(0,Number(existingMember?existingMember.paidAmount:$("initial_paid").value)||0);
 const due=Math.max(0,fee-paid);
 const status=fee<=0||paid>=fee?"Paid":paid>0?"Partially paid":"Pending";
 const chip=$("paymentStatusValue");
 chip.textContent=status;
 chip.className="payment-status-chip "+status.toLowerCase().replace(/\s+/g,"-");
 $("paymentPaidValue").textContent=money(paid);
 $("paymentDueValue").textContent=money(due);
 $("initial_paid").max=fee;
 if(!existingMember && Number($("initial_paid").value||0)>fee) $("initial_paid").value=fee;
}

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
async function api(url, options={}) {
  const r = await fetch(url,{headers:{"Content-Type":"application/json"},...options});
  const data = await r.json();
  if(!r.ok) throw new Error(data.error || "Something went wrong");
  return data;
}
function toast(msg){$("toast").textContent=msg;$("toast").classList.add("show");setTimeout(()=>$("toast").classList.remove("show"),2800)}
function statusPill(status){const key=String(status).toLowerCase().replace(/\s+/g,"-");return `<span class="pill ${key}">${esc(status)}</span>`}
function memberRows(rows, actions=true){
 if(!rows.length)return `<div class="empty">No members found. Add your first gym member to get started.</div>`;
 return `<table><thead><tr><th>MEMBER</th><th>PLAN</th><th>END DATE</th><th>STATUS</th><th>PAYMENT</th>${actions?"<th></th>":""}</tr></thead><tbody>${rows.map(m=>`<tr><td class="member-cell"><b>${esc(m.name)}</b><small>${esc(m.phone)}</small></td><td>${esc(m.plan)}</td><td>${dateFmt(m.end_date)}${m.daysLeft>=0&&m.daysLeft<=7?`<small style="display:block;color:#c27b21;margin-top:3px">${m.daysLeft===0?"Expires today":`${m.daysLeft} days left`}</small>`:""}</td><td>${statusPill(m.status)}</td><td>${statusPill(m.payment_status)}</td>${actions?`<td><button class="row-action" data-edit="${m.id}">Edit</button> <button class="row-action" data-renew="${m.id}">Renew</button> <button class="row-action delete-action" data-delete="${m.id}">Delete</button></td>`:""}</tr>`).join("")}</tbody></table>`;
}
async function loadDashboard(){
 const d=await api("/api/dashboard");
 $("totalMembers").textContent=d.total;$("activeMembers").textContent=d.active;$("upcomingMembers").textContent=d.upcoming;$("expiredMembers").textContent=d.expired;
 $("todayLabel").textContent=new Date().toLocaleDateString("en-IN",{weekday:"short",day:"numeric",month:"short",year:"numeric"});
 const upcoming=membersCache.filter(m=>m.daysLeft>=0&&m.daysLeft<=7);
 $("dashboardExpiring").innerHTML=memberRows(upcoming.slice(0,6),true);
}
async function loadMembers(q=""){
 membersCache=await api("/api/members?q="+encodeURIComponent(q));
 $("membersTable").innerHTML=memberRows(membersCache,true);
 $("renewalsTable").innerHTML=memberRows(membersCache.filter(m=>m.daysLeft<=7),true);
 $("dashboardExpiring").innerHTML=memberRows(membersCache.filter(m=>m.daysLeft>=0&&m.daysLeft<=7).slice(0,6),true);
}
async function loadNotifications(){
 const rows=await api("/api/notifications");
 $("notificationsTable").innerHTML=rows.length?`<table><thead><tr><th>DATE</th><th>MEMBER</th><th>RECIPIENT</th><th>DAYS LEFT</th><th>RESULT</th></tr></thead><tbody>${rows.map(n=>`<tr><td>${dateFmt(n.reminder_date)}</td><td><b>${esc(n.member_name||"Deleted member")}</b></td><td>${esc(n.recipient)}</td><td>${n.days_left}</td><td>${statusPill(n.status)}</td></tr>`).join("")}</tbody></table>`:`<div class="empty">No notification activity yet. Daily reminder activity will appear here.</div>`;
}

async function loadPayments(){
 const [members, transactions, dashboard]=await Promise.all([api("/api/members"),api("/api/payments"),api("/api/dashboard")]);
 $("paymentsMonthCollected").textContent=money(dashboard.monthlyRevenue);
 $("paymentsOutstanding").textContent=money(dashboard.outstanding);
 $("paymentsCount").textContent=transactions.length;
 const rows=members.filter(m=>m.dueAmount>0);
 $("paymentsMembersTable").innerHTML=rows.length?`<table><thead><tr><th>MEMBER</th><th>MEMBERSHIP FEE</th><th>PAID</th><th>DUE</th><th>STATUS</th><th></th></tr></thead><tbody>${rows.map(m=>`<tr><td class="member-cell"><b>${esc(m.name)}</b><small>${esc(m.phone)}</small></td><td>${money(m.fee)}</td><td>${money(m.paidAmount)}</td><td><b>${money(m.dueAmount)}</b></td><td>${statusPill(m.payment_status)}</td><td><button class="row-action" data-record-payment="${m.id}" data-name="${esc(m.name)}" data-due="${m.dueAmount}">Record payment</button></td></tr>`).join("")}</tbody></table>`:`<div class="empty">No outstanding membership payments. Great work!</div>`;
 $("paymentsHistoryTable").innerHTML=transactions.length?`<table><thead><tr><th>DATE</th><th>MEMBER</th><th>AMOUNT</th><th>METHOD</th><th>REFERENCE</th></tr></thead><tbody>${transactions.slice(0,50).map(p=>`<tr><td>${dateFmt(p.paid_on)}</td><td><b>${esc(p.member_name)}</b></td><td>${money(p.amount)}</td><td>${esc(p.method)}</td><td>${esc(p.reference||"—")}</td></tr>`).join("")}</tbody></table>`:`<div class="empty">No payment transactions recorded yet.</div>`;
}
async function loadReports(){
 const month=$("reportMonth").value || new Date().toISOString().slice(0,7);
 const r=await api("/api/reports?month="+encodeURIComponent(month));
 $("reportCollected").textContent=money(r.collected);
 $("reportPaymentCount").textContent=`${r.paymentCount} payment(s) received`;
 $("reportOutstanding").textContent=money(r.outstanding);
 $("reportNewMembers").textContent=r.newMembers;
 $("reportRenewals").textContent=r.renewals;
 $("reportBreakdown").innerHTML=`<div class="report-breakdown-item"><span>Paid memberships</span><b>${r.paidMembers}</b></div><div class="report-breakdown-item"><span>Partially paid</span><b>${r.partialMembers}</b></div><div class="report-breakdown-item"><span>Pending payments</span><b>${r.pendingMembers}</b></div><div class="report-breakdown-item"><span>Expired memberships</span><b>${r.expired}</b></div><div class="report-breakdown-item"><span>Total registered members</span><b>${r.totalMembers}</b></div>`;
 const max=Math.max(1,...r.monthly.map(x=>Number(x.collected)));
 $("monthlyCollections").innerHTML=r.monthly.length?r.monthly.map(x=>`<div class="chart-row"><span>${esc(x.month)}</span><div class="chart-track"><div class="chart-fill" style="width:${Math.max(0,Number(x.collected)/max*100)}%"></div></div><b>${money(x.collected)}</b></div>`).join(""):`<div class="empty">No collection data available for this period.</div>`;
}
function localISODate(){
 const now=new Date();
 return `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,"0")}-${String(now.getDate()).padStart(2,"0")}`;
}
function normalizePaymentDate(value){
 const raw=String(value||"").trim();
 if(/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
 const dmy=raw.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
 if(dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
 return raw;
}
function openPaymentModal(memberId,name,due){
 $("paymentForm").reset();
 $("paymentMemberId").value=memberId;
 $("paymentModalTitle").textContent=`Record payment · ${name}`;
 $("paymentAmount").value=Number(due||0);
 $("paymentAmount").max=Number(due||0);
 $("paymentDate").value=localISODate();
 $("paymentModal").classList.remove("hidden");
}
function closePaymentModal(){$("paymentModal").classList.add("hidden")}
function showView(name){
 document.querySelectorAll(".view").forEach(v=>v.classList.add("hidden"));
 $(name+"View").classList.remove("hidden");
 document.querySelectorAll(".nav").forEach(b=>b.classList.toggle("active",b.dataset.view===name));
 $("pageTitle").textContent=({dashboard:"Overview",members:"Members",renewals:"Renewal centre",payments:"Payments",reports:"Reports",notifications:"Notifications"})[name];
 if(name==="notifications")loadNotifications();
 if(name==="payments")loadPayments().catch(e=>toast(e.message));
 if(name==="reports")loadReports().catch(e=>toast(e.message));
}
document.querySelectorAll(".nav").forEach(b=>b.addEventListener("click",()=>showView(b.dataset.view)));
document.querySelectorAll("[data-goto]").forEach(b=>b.addEventListener("click",()=>showView(b.dataset.goto)));
function openModal(member){
 $("memberForm").reset();$("memberId").value=member?.id||"";
 $("modalTitle").textContent=member?"Edit member":"Add new member";
 $("start_date").value=member?.start_date||new Date().toISOString().slice(0,10);
 $("plan").value=member?.plan||"1 month";
 $("phone").value=member?normalizeIndianPhone(member.phone):"";
 ["name","email","notes"].forEach(k=>{if(member&&member[k]!==undefined)$(k).value=member[k]});
 $("fee").value=member?Number(member.fee||0):PLAN_PRICES[$("plan").value];
 const paidNow=member?Number(member.paidAmount||0):Number($("fee").value||1500);
 $("initial_paid").value=paidNow;
 $("initial_paid").disabled=!!member;
 $("initialPaidLabel").textContent=member?"Amount already paid (₹)":"Amount paid now (₹)";
 $("paymentPreviewHint").textContent=member?"Payment status is calculated from recorded transactions. To record another payment, use the Payments section.":"Status updates automatically as you enter the membership fee and amount paid.";
 $("whatsapp_consent").checked=!!member?.whatsapp_consent;
 updateEndDate();
 updatePaymentPreview(member||null);
 syncPlanPicker();
 $("memberModal").classList.remove("hidden");
}
function closeModal(){$("memberModal").classList.add("hidden")}
["addMemberTop","addMember","quickAdd"].forEach(id=>$(id).addEventListener("click",()=>openModal()));
$("closeModal").addEventListener("click",closeModal);$("cancelModal").addEventListener("click",closeModal);
$("memberModal").addEventListener("click",e=>{if(e.target===$("memberModal"))closeModal()});
document.addEventListener("click",async e=>{
 const b=e.target.closest("[data-edit]");if(!b)return;
 try{const m=await api("/api/members/"+b.dataset.edit);openModal(m)}catch(err){toast(err.message)}
});

document.addEventListener("click",async e=>{
 const b=e.target.closest("[data-renew]");if(!b)return;
 const m=membersCache.find(x=>String(x.id)===b.dataset.renew) || await api("/api/members/"+b.dataset.renew);
 const today=new Date().toISOString().slice(0,10);
 const start=m.end_date>=today?new Date(Date.parse(m.end_date+"T00:00:00")+86400000).toISOString().slice(0,10):today;
 const planInput=prompt("Choose plan: 1 month, 3 months, 6 months, Annual",m.plan);
 if(!planInput)return;
 const planAliases={"1 month":"1 month","1":"1 month","3 months":"3 months","3":"3 months","6 months":"6 months","6":"6 months","annual":"Annual"};
 const plan=planAliases[planInput.trim().toLowerCase()];
 if(!plan){toast("Choose 1 month, 3 months, 6 months or Annual");return}
 const startDate=prompt("Renewal start date (YYYY-MM-DD)",start);if(!startDate)return;
 const endDate=calculateEndDate(startDate,plan);
 if(!endDate){toast("Enter a valid start date");return}
 if(!confirm(`Renew ${m.name} for ${plan}? New expiry date: ${endDate}`))return;
 const fee=PLAN_PRICES[plan];
 const initialPaid=prompt(`Membership fee: ₹${fee}. Amount received now (₹). Enter 0 if unpaid.`,String(fee));if(initialPaid===null)return;
 const paymentMethod=Number(initialPaid)>0?(prompt("Payment method: Cash, UPI, Card, Bank transfer, Other","UPI")||"Cash"):"Cash";
 try{
   await api("/api/members/"+m.id+"/renew",{method:"POST",body:JSON.stringify({plan,start_date:startDate,end_date:endDate,fee:Number(fee),initial_paid:Number(initialPaid),payment_method:paymentMethod})});
   await refresh();toast("Membership renewed successfully");
 }catch(err){toast(err.message)}
});
document.addEventListener("click", async e => {
 const b = e.target.closest("[data-delete]");
 if (!b) return;
 const id = b.dataset.delete;
 const member = membersCache.find(m => String(m.id) === String(id));
 const name = member ? member.name : "this member";
 if (!confirm(`Delete ${name}? This action cannot be undone. Continue?`)) return;
 b.disabled = true;
 try {
  await api("/api/members/" + encodeURIComponent(id), {method:"DELETE"});
  await refresh();
  toast(`${name} deleted successfully`);
 } catch (err) {
  toast(err.message);
  b.disabled = false;
 }
});

setupPlanPicker();
syncPlanPicker();
$("plan").addEventListener("change",()=>{updateEndDate();updatePlanPrice();});
$("start_date").addEventListener("change",updateEndDate);
$("fee").addEventListener("input",()=>updatePaymentPreview($("memberId").value?{paidAmount:Number($("initial_paid").value||0)}:null));
$("initial_paid").addEventListener("input",()=>updatePaymentPreview());
$("phone").addEventListener("input",()=>{$("phone").value=$("phone").value.replace(/\D/g,"").slice(0,10)});
$("memberForm").addEventListener("submit",async e=>{
 e.preventDefault();
 const id=$("memberId").value;
 updateEndDate();
 const body=Object.fromEntries(["name","email","plan","start_date","end_date","fee","notes"].map(k=>[k,$(k).value]));
 body.initial_paid=Number($("initial_paid").value||0);
 body.whatsapp_consent=$("whatsapp_consent").checked;
 body.phone="+91"+normalizeIndianPhone($("phone").value);
 try{await api(id?"/api/members/"+id:"/api/members",{method:id?"PUT":"POST",body:JSON.stringify(body)});closeModal();await refresh();toast(id?"Member updated":"Member added successfully")}catch(err){toast(err.message)}
});
$("memberSearch").addEventListener("input",e=>loadMembers(e.target.value).catch(err=>toast(err.message)));

document.addEventListener("click",e=>{
 const b=e.target.closest("[data-record-payment]");if(!b)return;
 openPaymentModal(b.dataset.recordPayment,b.dataset.name,b.dataset.due);
});
$("closePaymentModal").addEventListener("click",closePaymentModal);
$("cancelPayment").addEventListener("click",closePaymentModal);
$("paymentModal").addEventListener("click",e=>{if(e.target===$("paymentModal"))closePaymentModal()});
$("paymentForm").addEventListener("submit",async e=>{
 e.preventDefault();
 const id=$("paymentMemberId").value;
 const body={amount:Number($("paymentAmount").value),paid_on:normalizePaymentDate($("paymentDate").value),method:$("paymentMethod").value,reference:$("paymentReference").value,notes:$("paymentNotes").value};
 try{await api("/api/members/"+id+"/payments",{method:"POST",body:JSON.stringify(body)});closePaymentModal();await loadPayments();await refresh();toast("Payment recorded successfully")}catch(err){toast(err.message)}
});
$("reportMonth").value=new Date().toISOString().slice(0,7);
$("reportMonth").addEventListener("change",()=>loadReports().catch(e=>toast(e.message)));
$("exportReport").addEventListener("click",()=>{window.location.href="/api/reports/export.csv?month="+encodeURIComponent($("reportMonth").value)});
$("runReminders").addEventListener("click",async()=>{
 $("runReminders").disabled=true;$("runReminders").textContent="Checking…";
 try{await api("/api/notifications/run",{method:"POST"});await loadNotifications();toast("Reminder check completed")}catch(e){toast(e.message)}
 finally{$("runReminders").disabled=false;$("runReminders").textContent="Run reminder check now"}
});
async function refresh(){await loadMembers();await loadDashboard()}
(async()=>{try{await api("/api/auth/me");await refresh()}catch(e){window.location.replace("/login")}})();
const logoutButton=document.getElementById("logoutBtn");
if(logoutButton)logoutButton.addEventListener("click",async()=>{try{await api("/api/auth/logout",{method:"POST"})}catch(_){}window.location.replace("/login")});
