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
let active,role,snapshot,loginError,loginStatus,confirmResult;
beforeEach(()=>{
 active=true;role="owner";loginError=null;loginStatus=null;confirmResult=null;snapshot={workspaceId:"w1",generatedAt:new Date().toISOString(),employees:[owner,staff],invitations:[],activity:[]};
 stubFetch(vi.fn(async(url,options)=>{
    const data=options?.body?JSON.parse(options.body):{};
    switch(url){
      case "/api/auth/me": if(loginStatus)return json(loginStatus,401);return active?json({...session,user:{...session.user,role}}):json({message:"Unauthorized"},401);
      case "/api/cloud-health":return json({status:"success"});
      case "/api/employees":return json({status:"success",snapshot,refreshedAt:Date.now()});
      case "/api/employees/refresh":return json({status:"success",snapshot,refreshedAt:Date.now(),message:"Employee directory refreshed."});
      case "/api/employees/direct-invite":{
        expect(data.reason).toBeUndefined();
        snapshot={...snapshot,invitations:[{id:"i",employeeId:"EMP003",fullName:data.email,email:data.email,role:data.role,status:"pending",expiresAt:new Date(Date.now()+500000).toISOString()}]};
        return json({status:"success",snapshot,refreshedAt:Date.now(),message:"Invitation created.",...(data.role==="owner"?{invitationCode:code}:{})},201);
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
      case "/api/enrollment/signup":expect(data.phone).toBeTruthy();expect(data.role).toBeUndefined();return json({status:"success",enrollmentStatus:"email_pending",message:"Check your inbox to verify your email."},202);
      case "/api/enrollment/confirm":if(confirmResult)return json(confirmResult.body,confirmResult.status);return json({status:"success",enrollmentStatus:"awaiting_approval",message:"Email verified. Your request is waiting for owner approval."});
      case "/api/enrollment/activate":return json({status:"success",enrollmentStatus:"awaiting_approval",message:"Request submitted. Your pharmacy owner must approve your account before you can sign in."});
      default:return json({message:"Not found"},404);
    }
 }));
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
async function openEmployees(u){
 render(<App/>);
 await screen.findByRole("heading",{name:"Welcome, Test."});
 await u.click(screen.getByRole("button",{name:"Employees",exact:true}));
 await screen.findByRole("heading",{name:/Incoming employee requests/});
 await u.click(screen.getByRole("button",{name:"Refresh from cloud"}));
 await screen.findByText("Test Staff",{exact:true});
}
test("owner refreshes directory, filters, creates invitation and receives code",async()=>{
 const u=userEvent.setup();await openEmployees(u);
 await u.selectOptions(screen.getByLabelText("Filter by role"),"staff");
 expect(screen.queryByText("owner@example.test")).toBeNull();
 await u.click(screen.getByRole("button",{name:"Add employee"}));
 await u.type(screen.getByLabelText("Invited email"),"new@example.test");
 await u.selectOptions(screen.getByLabelText("Role"),"owner");
 expect(screen.queryByLabelText("Reason for change")).toBeNull();
 await u.type(screen.getByLabelText("Your owner password"),pw);
 await u.click(screen.getByRole("button",{name:"Invite employee",exact:true}));
 await screen.findByRole("heading",{name:"Owner verification code"});
 expect(screen.getByLabelText("Owner verification code").value).toBe(code);
 expect(screen.getAllByText("new@example.test").length).toBeGreaterThan(0);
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
test("public signup asks for name and phone, but not invitation code",async()=>{
 active=false;const u=userEvent.setup();render(<App/>);
 await screen.findByRole("heading",{name:"Sign in to Dosely"});
 await u.click(screen.getByRole("button",{name:"Join as employee"}));
 await u.type(screen.getByLabelText("Email address"),"staff@example.test");
 expect(screen.queryByLabelText("Invitation code")).toBeNull();
 await u.type(screen.getByLabelText("Your full name"),"New Employee");
 await u.type(screen.getByLabelText("Phone number"),"+233201234567");
 await u.type(screen.getByLabelText("Password",{exact:true}),pw);
 await u.type(screen.getByLabelText("Confirm password"),pw);
 await u.click(screen.getByRole("button",{name:"Create employee account"}));
 await screen.findByText("Check your inbox to verify your email.");
});
test("manager cannot navigate to owner employee or activity page",async()=>{
 role="manager";render(<App/>);await screen.findByRole("heading",{name:"Welcome, Test."});
 expect(screen.queryByRole("button",{name:"Employees",exact:true})).toBeNull();
 expect(screen.queryByRole("button",{name:"Activity log",exact:true})).toBeNull();
});

function stubFetch(fn){vi.stubGlobal("fetch",vi.fn((url,...args)=>fn(String(url).replace("https://example.supabase.co/functions/v1/dosely-api",""),...args)));}

vi.mock("@supabase/supabase-js",()=>({createClient:()=>({auth:{getSession:async()=>({data:{session:{access_token:"synthetic-token-only-for-tests"}},error:null}),signOut:async()=>({error:null}),signInWithPassword:async()=>({error:loginError})}})}));

test("pending approval tab shows verified employee after code expiry and owner can approve",async()=>{
 snapshot.invitations=[{id:"i",employeeId:"EMP003",fullName:"Waiting Employee",email:"awaiting@example.test",role:"staff",status:"awaiting_approval",expiresAt:new Date(Date.now()-60000).toISOString(),requestedAt:new Date().toISOString()}];
 const u=userEvent.setup();await openEmployees(u);
 await screen.findByRole("heading",{name:"Incoming employee requests (1)"});
 await screen.findByText("Waiting Employee");
 await u.click(screen.getByRole("button",{name:"Approve Waiting Employee"}));
 expect(screen.queryByLabelText("Reason for change")).toBeNull();
 await u.type(screen.getByLabelText("Your owner password"),pw);
 await u.click(screen.getByRole("button",{name:"Approve employee",exact:true}));
 await screen.findByText("Employee approved. They can now sign in.");
 expect(screen.getByRole("button",{name:"Pending approvals (0)"})).toBeTruthy();
});

test("private owner link asks for separate code and confirms signup",async()=>{
 active=false;window.location.hash="#invite="+"a".repeat(64)+"&owner=1";
 try{const u=userEvent.setup();render(<App/>);await screen.findByRole("heading",{name:"Create owner account"});
  await u.type(screen.getByLabelText("Your full name"),"Invited Owner");await u.type(screen.getByLabelText("Phone number"),"+233201234567");
  await u.type(screen.getByLabelText("Email address"),"coowner@example.test");await u.type(screen.getByLabelText("Owner verification code"),code);
  await u.type(screen.getByLabelText("Password",{exact:true}),pw);await u.type(screen.getByLabelText("Confirm password"),pw);
  await u.click(screen.getByRole("button",{name:"Create account"}));await screen.findByText("Check your inbox to verify your email.");
 }finally{window.location.hash="";}
});
test("email link opens a confirmation page without needing passwords",async()=>{
 active=false;window.location.hash="#verify="+"b".repeat(64);
 try{const u=userEvent.setup();render(<App/>);await screen.findByRole("heading",{name:"Verify your email"});
  expect(screen.queryByLabelText("Password",{exact:true})).toBeNull();
  await u.click(screen.getByRole("button",{name:"Verify email",exact:true}));await screen.findByText("Email verified. Your request is waiting for owner approval.");await screen.findByRole("heading",{name:"Awaiting owner approval"});
 }finally{window.location.hash="";}
});


async function submitLogin(u,password=pw){
 await screen.findByRole("heading",{name:"Sign in to Dosely"});
 await u.type(screen.getByLabelText("Email address"),"employee@example.test");
 await u.type(screen.getByLabelText("Password",{exact:true}),password);
 await u.click(screen.getByRole("button",{name:"Sign in",exact:true}));
}
test("a confirmed applicant signing in sees awaiting approval, not an email error",async()=>{
 active=false;const u=userEvent.setup();render(<App/>);
 await screen.findByRole("heading",{name:"Sign in to Dosely"});
 loginStatus={code:"ENROLLMENT_AWAITING_APPROVAL",message:"Email verified. Your request is waiting for owner approval."};
 await submitLogin(u);
 await screen.findByRole("heading",{name:"Awaiting owner approval"});
 expect(screen.queryByRole("navigation",{name:"Main navigation"})).toBeNull();
 expect(screen.queryByText(/email has not been verified/i)).toBeNull();
});
test("unverified email and incorrect credentials have separate outcomes",async()=>{
 active=false;const u=userEvent.setup();render(<App/>);
 loginError={code:"invalid_credentials",status:400};
 await submitLogin(u,"short-old-password");
 await screen.findByText(/Incorrect email or password/);
 loginError={code:"email_not_confirmed",status:400};
 await u.click(screen.getByRole("button",{name:"Sign in",exact:true}));
 await screen.findByRole("heading",{name:"Check your email"});
 expect(screen.queryByText(/waiting for owner approval/i)).toBeNull();
});
test("expired confirmation link never claims success",async()=>{
 window.location.hash="#verify="+"b".repeat(64);active=false;
 confirmResult={status:400,body:{code:"INVALID_VERIFICATION_LINK",message:"This verification link is invalid, expired or already used."}};
 try{const u=userEvent.setup();render(<App/>);await u.click(await screen.findByRole("button",{name:"Verify email",exact:true}));
 await screen.findByRole("heading",{name:"Verification link unavailable"});
 expect(screen.queryByRole("heading",{name:"Email verified"})).toBeNull();
 expect(window.location.hash).toBe("");
 }finally{window.location.hash="";}
});
test("private invitation confirmation displays active status, not approval",async()=>{
 window.location.hash="#verify="+"c".repeat(64);active=false;
 confirmResult={status:200,body:{status:"success",enrollmentStatus:"active",message:"Email verified. Your account is active."}};
 try{const u=userEvent.setup();render(<App/>);await u.click(await screen.findByRole("button",{name:"Verify email",exact:true}));
 await screen.findByRole("heading",{name:"Email verified"});
 expect(screen.queryByRole("heading",{name:"Awaiting owner approval"})).toBeNull();
 }finally{window.location.hash="";}
});
test("legacy Supabase callback confirms server status instead of treating redirect as success",async()=>{
 active=false;loginStatus={code:"ENROLLMENT_AWAITING_APPROVAL",message:"Email verified. Your request is waiting for owner approval."};
 window.location.hash="#access_token=synthetic-legacy-callback-token&refresh_token=synthetic-refresh&type=signup";
 try{const u=userEvent.setup();render(<App/>);
 await u.click(await screen.findByRole("button",{name:"Verify email",exact:true}));
 await screen.findByRole("heading",{name:"Awaiting owner approval"});
 expect(window.location.hash).toBe("");
 }finally{window.location.hash="";}
});
