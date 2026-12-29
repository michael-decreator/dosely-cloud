import React from "react";
import { beforeEach,afterEach,test,expect,vi } from "vitest";
import {render,screen,cleanup} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./src/App.jsx";

const pw="test-password-12345";
const code="012345";
const staff={id:"m2",userId:"u2",fullName:"Test Staff",email:"staff@example.test",employeeId:"EMP002",role:"staff",status:"active"};
const owner={id:"m1",userId:"u1",fullName:"Test Owner",email:"owner@example.test",employeeId:"EMP001",role:"owner",status:"active"};
const session={status:"success",user:{id:"u1",fullName:owner.fullName,email:owner.email,role:"owner",employeeId:"EMP001"},workspace:{id:"w1",name:"Test Shop"},expiresAt:Date.now()+3600000};
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json"}});
let active,role,snapshot;
beforeEach(()=>{
 active=true;role="owner";snapshot={workspaceId:"w1",generatedAt:new Date().toISOString(),employees:[owner,staff],invitations:[],activity:[]};
 stubFetch(vi.fn(async(url,options)=>{
    const data=options?.body?JSON.parse(options.body):{};
    switch(url){
      case "/api/auth/me": return active?json({...session,user:{...session.user,role}}):json({message:"Unauthorized"},401);
      case "/api/cloud-health":return json({status:"success"});
      case "/api/employees":return json({status:"success",snapshot:null,refreshedAt:null});
      case "/api/employees/refresh":return json({status:"success",snapshot,refreshedAt:Date.now(),message:"Employee directory refreshed."});
      case "/api/employees/invite":{
        expect(data.reason).toBeUndefined();
        snapshot={...snapshot,invitations:[{id:"i",employeeId:"EMP003",fullName:data.fullName,email:data.email,role:data.role,status:"pending",expiresAt:new Date(Date.now()+500000).toISOString()}]};
        return json({status:"success",snapshot,refreshedAt:Date.now(),message:"Invitation created.",invitationCode:code},201);
      }
      case "/api/employees/approve":{
        expect(data.reason).toBeUndefined();expect(data.targetId).toBe("i");expect(data.password).toBe(pw);
        const i=snapshot.invitations[0];snapshot={...snapshot,invitations:[],employees:[...snapshot.employees,{...i,status:"active"}]};
        return json({status:"success",snapshot,message:"Employee approved. They can now sign in."});
      }
      case "/api/employees/update":{
        snapshot={...snapshot,employees:[owner,{...staff,role:data.role,status:data.status,fullName:data.fullName}],activity:[{id:"a",targetName:data.fullName,targetEmployeeId:"EMP002",action:"employee_updated",actorName:owner.fullName,actorEmployeeId:"EMP001",actorRole:"owner",reason:data.reason,before:{role:"staff",status:"active"},after:{role:data.role,status:data.status},createdAt:new Date().toISOString()}]};
        return json({status:"success",snapshot,refreshedAt:Date.now(),message:"Employee updated."});
      }
      case "/api/enrollment/register":return json({status:"success",message:"Verify email, then submit for approval."},202);
      case "/api/enrollment/activate":return json({status:"success",message:"Request submitted. Your pharmacy owner must approve your account before you can sign in."});
      default:return json({message:"Not found"},404);
    }
 }));
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
async function openEmployees(u){
 render(<App/>);
 await screen.findByRole("heading",{name:"Welcome, Test."});
 await u.click(screen.getByRole("button",{name:"Employees",exact:true}));
 await screen.findByText("No employee directory loaded.",{exact:false});
 await u.click(screen.getByRole("button",{name:"Refresh from cloud"}));
 await u.type(screen.getByLabelText("Your owner password"),pw);
 await u.click(screen.getByRole("button",{name:"Refresh employee directory"}));
 await screen.findByText("Test Staff",{exact:true});
}
test("owner refreshes directory, filters, creates invitation and receives code",async()=>{
 const u=userEvent.setup();await openEmployees(u);
 await u.selectOptions(screen.getByLabelText("Filter by role"),"staff");
 expect(screen.queryByText("owner@example.test")).toBeNull();
 await u.click(screen.getByRole("button",{name:"Add employee"}));
 await u.type(screen.getByLabelText("Full name"),"New Employee");
 await u.type(screen.getByLabelText("Employee email"),"new@example.test");
 expect(screen.queryByLabelText("Reason for change")).toBeNull();
 await u.type(screen.getByLabelText("Your owner password"),pw);
 await u.click(screen.getByRole("button",{name:"Invite employee",exact:true}));
 await screen.findByRole("heading",{name:"Invitation created"});
 expect(screen.getByLabelText("Invitation code").value).toBe(code);
 expect(screen.getByText("New Employee")).toBeTruthy();
});
test("owner edits employee then views activity reason",async()=>{
 const u=userEvent.setup();await openEmployees(u);
 await u.click(screen.getByRole("button",{name:"Edit",exact:true}));
 await u.selectOptions(screen.getByLabelText("Role",{exact:true}),"manager");
 await u.selectOptions(screen.getByLabelText("Account status"),"suspended");
 await u.type(screen.getByLabelText("Reason for change"),"Changed access");
 await u.type(screen.getByLabelText("Your owner password"),pw);
 await u.click(screen.getByRole("button",{name:"Edit employee",exact:true}));
 await screen.findByText("Employee updated.");
 await u.click(screen.getAllByRole("button",{name:"Activity log",exact:true}).at(-1));
 await screen.findByText("Changed access",{exact:false});
});
test("employee registration and activation form submit separately",async()=>{
 active=false;const u=userEvent.setup();render(<App/>);
 await screen.findByRole("heading",{name:"Sign in to Dosely"});
 await u.click(screen.getByRole("button",{name:"Join as employee"}));
 await u.type(screen.getByLabelText("Email address"),"staff@example.test");
 await u.type(screen.getByLabelText("Invitation code"),code);
 await u.type(screen.getByLabelText("Password",{exact:true}),pw);
 await u.type(screen.getByLabelText("Confirm password"),pw);
 await u.click(screen.getByRole("button",{name:"Create employee account"}));
 await screen.findByRole("heading",{name:"Submit for approval"});
 await u.type(screen.getByLabelText("Invitation code"),code);
 await u.type(screen.getByLabelText("Password",{exact:true}),pw);
 await u.click(screen.getByRole("button",{name:"Submit for approval",exact:true}));
 await screen.findByText("Request submitted. Your pharmacy owner must approve your account before you can sign in.");
});
test("manager cannot navigate to owner employee or activity page",async()=>{
 role="manager";render(<App/>);await screen.findByRole("heading",{name:"Welcome, Test."});
 expect(screen.queryByRole("button",{name:"Employees",exact:true})).toBeNull();
 expect(screen.queryByRole("button",{name:"Activity log",exact:true})).toBeNull();
});

function stubFetch(fn){vi.stubGlobal("fetch",vi.fn((url,...args)=>fn(String(url).replace("https://example.supabase.co/functions/v1/dosely-api",""),...args)));}

vi.mock("@supabase/supabase-js",()=>({createClient:()=>({auth:{getSession:async()=>({data:{session:{access_token:"synthetic-token-only-for-tests"}},error:null}),signOut:async()=>({error:null}),signInWithPassword:async()=>({error:null})}})}));

test("pending approval tab shows verified employee after code expiry and owner can approve",async()=>{
 snapshot.invitations=[{id:"i",employeeId:"EMP003",fullName:"Waiting Employee",email:"awaiting@example.test",role:"staff",status:"awaiting_approval",expiresAt:new Date(Date.now()-60000).toISOString(),requestedAt:new Date().toISOString()}];
 const u=userEvent.setup();await openEmployees(u);
 await u.click(screen.getByRole("button",{name:"Pending approvals (1)"}));
 await screen.findByText("Waiting Employee");
 await u.click(screen.getByRole("button",{name:"Approve Waiting Employee"}));
 expect(screen.queryByLabelText("Reason for change")).toBeNull();
 await u.type(screen.getByLabelText("Your owner password"),pw);
 await u.click(screen.getByRole("button",{name:"Approve employee",exact:true}));
 await screen.findByText("Employee approved. They can now sign in.");
 expect(screen.getByRole("button",{name:"Pending approvals (0)"})).toBeTruthy();
});
