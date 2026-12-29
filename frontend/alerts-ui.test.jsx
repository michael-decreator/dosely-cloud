import React from "react";
import {beforeEach,afterEach,test,expect,vi} from "vitest";
import {render,screen,cleanup,within,waitFor} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./src/App.jsx";
import {SearchPicker,productOption} from "./src/SearchPicker";
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json"}});
let role,counts;
const item={id:"i",product_id:"p",product_name:"Paracetamol",variant:"",sku:"DS-001",category_id:"c",category_name:"Medicine",available:0,sellable:0,expired:0,unverified:0,price_minor:800,low_stock_threshold:3,batches:[],expiry_policy:"dated",version:1};
beforeEach(()=>{
 role="staff";counts={expiry:1,stock:1,refunds:1};
 stubFetch(vi.fn(async url=>{
  if(url==="/api/auth/me")return json({user:{id:"u",fullName:"Test User",email:"user@example.test",role,employeeId:"EMP1"},workspace:{id:"w",name:"Test Pharmacy"},expiresAt:Date.now()+3600000});
  if(url==="/api/cloud-health")return json({status:"success"});
  if(url.startsWith("/api/alerts?")){
   const kind=new URLSearchParams(url.split("?")[1]).get("kind");
   return json({counts,kind,today:"2026-12-26",until:"2027-01-09",refundSince:"2026-12-13",page:1,pages:1,rows:!counts[kind]?[]:kind==="expiry"?[{id:"j",name:"Ibuprofen",sku:"DS-002",category:"Medicine",expiry:"2027-01-09",quantity:5}]:kind==="approvals"?[{id:"invite",name:"Waiting Staff",email:"join@example.test",role:"staff",requested_at:"2026-12-26T10:00:00Z"}]:kind==="stock"?[{id:"i",name:"Paracetamol",sku:"DS-001",category:"Medicine",quantity:0}]:[{id:"r",invoice:"INV-001",actor_name:"Test Manager",actor_employee_id:"EMP2",created_at:"2026-12-26T10:00:00Z"}]});
  }
  if(url==="/api/employees")return json({snapshot:{employees:[],activity:[],invitations:[{id:"invite",fullName:"Waiting Staff",email:"join@example.test",role:"staff",status:"awaiting_approval",requestedAt:"2026-12-26T10:00:00Z"}]},refreshedAt:Date.now()});
  if(url==="/api/catalogue")return json({items:[item],products:[{id:"p",name:"Paracetamol",category_id:"c"}],categories:[{id:"c",name:"Medicine"}],preferences:{},currency:"GHS"});
  if(url.endsWith("/history"))return json({events:[]});
  return json({message:"Not found"},404);
 }));
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
test("staff can open the top-right alerts, see all three types and refresh without inventory access",async()=>{
 const u=userEvent.setup();render(<App/>);
 await u.click(await screen.findByRole("button",{name:"Alerts, 3 unread alerts"}));
 await screen.findByText("Expires in 14 days");
 expect(screen.queryByRole("button",{name:/Employee approvals/})).toBeNull();
 await u.click(screen.getByRole("button",{name:/Out of stock 1/}));
 const stock=await screen.findByText("Restock needed");expect(stock.closest("tr").classList.contains("ds-stock-empty")).toBe(true);
 expect(screen.queryByRole("button",{name:"View product"})).toBeNull();
 await u.click(screen.getByRole("button",{name:/Recent refunds 1/}));
 await screen.findByText("INV-001");
 expect(screen.queryByRole("button",{name:"Inventory",exact:true})).toBeNull();
 counts={expiry:0,stock:0,refunds:0};await u.click(screen.getByRole("button",{name:"Refresh alerts"}));
 await screen.findByRole("button",{name:"Alerts, 0 unread alerts"});
 await screen.findByText("No refunds recorded in the last 14 calendar days.");
});
test("owner opens product from restock alert, whole inventory row is red",async()=>{
 role="owner";const u=userEvent.setup();render(<App/>);
 await u.click(await screen.findByRole("button",{name:"Alerts, 3 unread alerts"}));
 await u.click(screen.getByRole("button",{name:/Out of stock 1/}));
 await u.click(await screen.findByRole("button",{name:"View product"}));
 await screen.findByRole("heading",{name:"Product information"});
 expect(within(document.querySelector(".inventory-metric.ds-stock-empty")).getByText("Out of stock",{exact:true})).toBeTruthy();
 await u.click(screen.getByRole("button",{name:"Inventory",exact:true}));
 await waitFor(()=>expect(within(document.querySelector(".inventory-list")).getByText("Out of stock",{exact:true}).closest("tr").classList.contains("ds-stock-empty")).toBe(true));
});
test("POS-style product search shows empty stock in red without changing selection",async()=>{
 const u=userEvent.setup(),change=vi.fn();render(<SearchPicker label="Product / medicine" options={[productOption(item)]} value="" onChange={change}/>);
 await u.type(screen.getByRole("combobox"),"para");
 const option=await screen.findByRole("option",{name:/Paracetamol/});expect(option.classList.contains("ds-stock-empty")).toBe(true);
 expect(within(option).getByText(/Out of stock/)).toBeTruthy();
 await u.click(option);expect(change).toHaveBeenCalledWith("i");
});

function stubFetch(fn){vi.stubGlobal("fetch",vi.fn((url,...args)=>fn(String(url).replace("https://example.supabase.co/functions/v1/dosely-api",""),...args)));}

vi.mock("@supabase/supabase-js",()=>({createClient:()=>({auth:{getSession:async()=>({data:{session:{access_token:"synthetic-token-only-for-tests"}},error:null}),signOut:async()=>({error:null}),signInWithPassword:async()=>({error:null})}})}));

test("owner bell includes approvals and opens the pending employee list",async()=>{
 role="owner";counts={expiry:1,stock:1,refunds:1,approvals:1};
 const u=userEvent.setup();render(<App/>);
 await u.click(await screen.findByRole("button",{name:"Alerts, 4 unread alerts"}));
 await u.click(screen.getByRole("button",{name:/Employee approvals 1/}));
 await screen.findByText("Waiting Staff");
 await u.click(screen.getByRole("button",{name:"Review request"}));
 await screen.findByRole("button",{name:"Approve Waiting Staff"});
 expect(screen.getByRole("button",{name:"Pending approvals (1)"}).getAttribute("aria-current")).toBe("page");
});

test("marking an approval alert read updates the bell without removing the request",async()=>{
 const u=userEvent.setup();role="owner";counts={expiry:0,stock:0,refunds:0,approvals:1};let read=false;
 stubFetch(vi.fn(async(url,options)=>{
  if(url==="/api/auth/me")return json({user:{id:"u",fullName:"Test User",email:"user@example.test",role,employeeId:"EMP1"},workspace:{id:"w",name:"Test Pharmacy"},expiresAt:Date.now()+3600000});
  if(url==="/api/cloud-health")return json({status:"success"});
  if(url==="/api/alerts/read"){const data=JSON.parse(options.body);expect(data.key).toBe("invite");read=data.read;}
  if(!url.startsWith("/api/alerts?")&&url!=="/api/alerts/read")return json({message:"Not found"},404);
  const kind=url.startsWith("/api/alerts?")?new URLSearchParams(url.split("?")[1]).get("kind"):"approvals";
  return json({counts,unreadCounts:{...counts,approvals:read?0:1},kind,today:"2026-12-26",page:1,pages:1,rows:kind==="approvals"?[{id:"invite",alert_key:"invite",name:"Verified Applicant",email:"join@example.test",role:"staff",requested_at:"2026-12-26T10:00:00Z",is_read:read}]:[]});
 }));
 render(<App/>);await u.click(await screen.findByRole("button",{name:"Alerts, 1 unread alerts"}));
 await u.click(await screen.findByRole("button",{name:"Mark read"}));
 await screen.findByRole("button",{name:"Alerts, 0 unread alerts"});
 expect(screen.getByText("Verified Applicant")).toBeTruthy();
 expect(screen.getByRole("button",{name:"Review request"})).toBeTruthy();
 await u.click(await screen.findByRole("button",{name:"Mark unread"}));
 await screen.findByRole("button",{name:"Alerts, 1 unread alerts"});
});

test("owner can review approvals and see their bell count even when stock alerts fail",async()=>{
 role="owner";const u=userEvent.setup();
 stubFetch(vi.fn(async url=>{
  if(url==="/api/auth/me")return json({user:{id:"u",fullName:"Test Owner",email:"owner@example.test",role,employeeId:"EMP1"},workspace:{id:"w",name:"Test Pharmacy"},expiresAt:Date.now()+3600000});
  if(url==="/api/cloud-health")return json({status:"success"});
  if(url.startsWith("/api/alerts?")){
   const kind=new URLSearchParams(url.split("?")[1]).get("kind");
   return json({counts:{stock:0,refunds:0,approvals:1},unreadCounts:{stock:0,refunds:0,approvals:1},errors:{expiry:"Cloud database update or permissions need attention (42P01)."},kind,page:1,pages:1,rows:kind==="approvals"?[{id:"i",name:"Recovered Employee",email:"recovered@example.test",role:"staff",requested_at:"2026-12-26T10:00:00Z"}]:[]});
  }
  return json({message:"Not found"},404);
 }));
 render(<App/>);
 await u.click(await screen.findByRole("button",{name:"Alerts, 1 unread alerts"}));
 await screen.findByText(/Some alert types are unavailable/);
 await screen.findByText("Recovered Employee");
 await u.click(screen.getByRole("button",{name:/Expiry alerts/}));
 await waitFor(()=>expect(within(document.querySelector(".ds-alert-list")).getByRole("alert").textContent).toContain("42P01"));
 await u.click(screen.getByRole("button",{name:/Employee approvals 1/}));
 await screen.findByText("Recovered Employee");
});
