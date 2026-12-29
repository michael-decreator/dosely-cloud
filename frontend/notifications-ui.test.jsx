import React from "react";
import {test,expect,vi,afterEach} from "vitest";
import {render,screen,cleanup} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Notifications from "./src/Notifications";
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const settings={active:0,daily_enabled:1,weekly_enabled:1,daily_time:"23:30",weekly_time:"23:30",weekly_day:0,version:0};
const initial={status:"success",settings,configured:true,ownerEmail:"owner@example.test",latestDelivery:null};
const json=data=>new Response(JSON.stringify(data),{status:200});
test("schedule initially paused and Ghana defaults; save only after password confirmation",async()=>{
 const u=userEvent.setup();let saved;
 stubFetch(vi.fn(async(url,opts)=>{
   if(url==="/api/notifications/settings"){saved=JSON.parse(opts.body);return json({...initial,settings:{...saved,version:1,daily_next:"2026-12-25T23:30:00.000Z"}});}
   return json(initial);
 }));
 render(<Notifications/>);
 expect(await screen.findByText("Paused")).toBeTruthy();
 expect(screen.getByLabelText("Verified recipient").value).toBe("owner@example.test");
 expect(screen.getAllByLabelText("Send at").map(x=>x.value)).toEqual(["23:30","23:30"]);
 expect(screen.getByLabelText("Day").value).toBe("0");
 await u.click(screen.getByRole("button",{name:"Save schedule"}));
 await screen.findByText("Enter your current owner password to confirm.");
 await u.click(screen.getByLabelText("Enable automatic email reports"));
 await u.type(screen.getByLabelText("Current owner password"),"test-owner-password-123");
 await u.click(screen.getByRole("button",{name:"Save schedule"}));
 await screen.findByText("Automatic email schedule saved.");
 expect(saved.active).toBe(true);expect(saved.daily_time).toBe("23:30");expect(saved.weekly_day).toBe(0);
 expect(screen.getByLabelText("Current owner password").value).toBe("");
});
test("test request queues; latest status distinguishes acceptance from final inbox delivery",async()=>{
 const u=userEvent.setup();let sent;
 stubFetch(vi.fn(async(url,opts)=>{
   if(url==="/api/notifications/send"){sent=JSON.parse(opts.body);return json({message:"Email queued. Check the latest email status and your inbox."});}
   return json({...initial,latestDelivery:sent?{kind:"test",status:"accepted",updated_at:"2026-12-25T15:00:01.000Z"}:null});
 }));
 render(<Notifications/>);await screen.findByText("Paused");
 await u.type(screen.getByLabelText("Current owner password"),"test-owner-password-123");
 await u.click(screen.getByRole("button",{name:"Send test email"}));
 await screen.findByText("Provider accepted");expect(screen.queryByText("Email history")).toBeNull();expect(screen.queryByRole("table")).toBeNull();expect(sent.kind).toBe("test");expect(sent.requestId.length).toBe(36);
});

function stubFetch(fn){vi.stubGlobal("fetch",vi.fn((url,...args)=>fn(String(url).replace("https://example.supabase.co/functions/v1/dosely-api",""),...args)));}

vi.mock("@supabase/supabase-js",()=>({createClient:()=>({auth:{getSession:async()=>({data:{session:{access_token:"synthetic-token-only-for-tests"}},error:null}),signOut:async()=>({error:null}),signInWithPassword:async()=>({error:null})}})}));
