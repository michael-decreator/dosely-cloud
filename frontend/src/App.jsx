import Alerts,{AlertButton,useAlerts} from "./Alerts";
import { NavIcon, Icon } from "./UI";
import Notifications from "./Notifications";
import {Customers, StockAlerts, BusinessReports} from "./Operations";
import Shared,{allowed,modulePermission,useSharedStatus} from "./Shared";
import Backups from "./Backups";
import { Suppliers,Purchases } from "./Procurement";
import { Analytics,PointOfSale,SalesPage,Expenses,StockReport,CashReconciliation,DailySales} from "./Business";
import { Fragment, useCallback, useEffect, useState } from "react";
import { createClient } from "@supabase/supabase-js";
import { api, getSession, getCloudStatus, passwordError } from "./api";
import "./App.css";
import Employees from "./Employees.jsx";
import Catalogue from "./Catalogue.jsx";
import ProfileSettings from "./ProfileSettings.jsx";

const roleNames = {
  owner: "Owner",
  manager: "Manager",
  staff: "Staff",
};
const roleName = (role) => roleNames[role] || "Member";

const moduleItems = [
  { label:"Point of sale", target:"pos", roles:["owner","manager","staff"], group:"SALES" },
  { label:"Daily sales", target:"daily-sales", roles:["owner","manager"], group:"SALES" },
  { label:"Sales & receipts", target:"sales", roles:["owner","manager"], group:"SALES" },
  { label:"My sales", target:"sales", roles:["staff"], group:"SALES" },
  { label:"Customers", target:"customers", roles:["owner","manager"], group:"SALES" },
  { label:"Inventory", target:"inventory", roles:["owner","manager"], group:"STOCK" },
  { label:"Stock alerts", target:"stock-alerts", roles:["owner","manager"], group:"STOCK" },
  { label:"Suppliers", target:"suppliers", roles:["owner","manager"], group:"STOCK" },
  { label:"Stock reconciliation", target:"reconcile", roles:["owner","manager"], group:"STOCK" },
  { label:"Stock report", target:"stock-report", roles:["owner","manager"], group:"STOCK" },
  { label:"Cash reconciliation", target:"cash-reconcile", roles:["owner","manager"], group:"FINANCE" },
  { label:"Expenses", target:"expenses", roles:["owner","manager"], group:"FINANCE" },
  { label:"Financial report", target:"financial", roles:["owner","manager"], group:"FINANCE" },
  { label:"Business reports", target:"reports", roles:["owner","manager"], group:"FINANCE" },
  { label:"Employees", target:"employees", roles:["owner"], group:"TEAM" },
  { label:"Activity log", target:"activity", roles:["owner"], group:"TEAM" },
];

function Brand({ light = false }) {
  return (
    <div className={`brand ${light ? "brand-light" : ""}`}>
      <span className="brand-mark" aria-hidden="true">D<span>.</span></span>
      <span>Dosely</span>
    </div>
  );
}

function Notice({ kind = "error", children }) {
  if (!children) return null;
  return <div className={`notice notice-${kind}`} role={kind === "error" ? "alert" : "status"}>{children}</div>;
}

function Field({ label, ...props }) {
  return <label className="field"><span>{label}</span><input {...props} /></label>;
}

// Confirmation callbacks can come from Dosely's custom verification email or
// from a previous Supabase action link. A redirect alone is never proof of verification.
function readEnrollmentLink() {
  const fragment=new URLSearchParams(window.location.hash.slice(1)),query=new URLSearchParams(window.location.search);
  const error=fragment.get("error")||query.get("error")||fragment.get("error_code")||query.get("error_code");
  const type=fragment.get("type")||query.get("type");
  const hash=fragment.get("verify")||(type==="email"||type==="signup"?query.get("token_hash"):null);
  const callbackToken=(type==="signup"||type==="email")?fragment.get("access_token"):null;
  return {invite:fragment.get("invite"),ownerInvite:fragment.get("owner")==="1",hash,callbackToken,
    invalid:!!error||(!hash&&!callbackToken&&(fragment.has("verify")||fragment.has("access_token")||query.has("code")||query.has("token_hash")))};
}
const enrollmentViews={
  email_pending:{title:"Check your email",description:"Your account is not verified yet. Open the newest verification email, then complete verification.",step:1},
  awaiting_approval:{title:"Awaiting owner approval",description:"Your email is verified. Your application is awaiting the pharmacy owner’s approval. You will be able to access Dosely once it is approved.",step:2},
  active:{title:"Email verified",description:"Your account is active. Sign in to start using Dosely.",step:3},
  expired:{title:"Invitation expired",description:"Your invitation or application has expired. Ask your owner for a new invitation or apply again as an employee."},
  cancelled:{title:"Application declined or cancelled",description:"Your application or invitation is no longer active. Contact your pharmacy owner."},
  suspended:{title:"Account suspended",description:"Your account is suspended. Contact your pharmacy owner."},
  deactivated:{title:"Account deactivated",description:"Your account has been deactivated. Contact your pharmacy owner."},
  pending:{title:"Awaiting activation",description:"Your account is not active yet. Contact your pharmacy owner."},
  none:{title:"No application found",description:"Your email is verified, but no pharmacy application is linked to your account. Apply as an employee or contact the owner."}
};
function statusFromError(err){
  if(err?.code==="EMAIL_NOT_VERIFIED"||err?.code==="ENROLLMENT_UNVERIFIED")return "email_pending";
  const status=err?.code?.startsWith("ENROLLMENT_")?err.code.slice(11).toLowerCase():"";
  return Object.hasOwn(enrollmentViews,status)?status:"";
}

function AuthPage({ onLogin, initialStatus="" }) {
  const [link]=useState(readEnrollmentLink);
  const {invite,hash:verification,ownerInvite,callbackToken}=link;
  const [accountStatus,setAccountStatus]=useState(initialStatus);
  const [mode, setMode] = useState(()=>initialStatus?"account-status":link.invalid?"invalid-link":verification||callbackToken?"verify":invite?"private-register":"login");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [email, setEmail] = useState("");

  function changeMode(next) {
    setMode(next);
    setError("");
    setNotice("");
    setShowPassword(false);
  }

  function showStatus(status,message=""){
    setAccountStatus(status);changeMode("account-status");setNotice(message);
  }
  function handleEnrollment(result){
    if(!Object.hasOwn(enrollmentViews,result.enrollmentStatus))throw new Error("The cloud returned no verified account status. Sign in to check your account, or deploy the latest Dosely backend.");
    window.history.replaceState(null,"",window.location.pathname);
    showStatus(result.enrollmentStatus,result.message);
  }

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setError("");
    setNotice("");
    const form = new FormData(event.currentTarget);
    const address = email.trim();
    const password = String(form.get("password") || "");

    if (["private-register","employee-register","employee-activate"].includes(mode)) {
      const problem = passwordError(password);
      if (problem) { setError(problem); return; }
    }
    if (["private-register","employee-register"].includes(mode) && password !== form.get("confirmPassword")) {
      setError("The passwords do not match.");
      return;
    }

    setBusy(true);
    try {
      if (mode === "login") {
        await api("/api/auth/login", { method: "POST", body: { email: address, password } });
        // Confirm cloud authorization, rather than trusting browser state.
        const session = await getSession({throwInactive:true});
        if (!session) throw new Error("Sign-in did not establish an active session. Try again.");
        onLogin(session);
      } else if (mode === "verify") {
        if(callbackToken){
          try{
            const session=await api("/api/auth/me",{confirmationToken:callbackToken});
            if(!session.user?.id||!session.workspace?.id)throw new Error("Unable to confirm account access. Sign in to check your status.");
            handleEnrollment({enrollmentStatus:"active"});
          }catch(err){
            const status=statusFromError(err);
            if(!status)throw err;
            handleEnrollment({enrollmentStatus:status});
          }
        }else{
          const result=await api("/api/enrollment/confirm",{method:"POST",body:{tokenHash:verification}});
          handleEnrollment(result);
        }
      } else if (["employee-register","private-register"].includes(mode)) {
        const result=await api("/api/enrollment/signup",{method:"POST",body:{email:address,password,
          fullName:String(form.get("fullName")||"").trim(),phone:String(form.get("phone")||"").trim(),
          ...(mode==="private-register"?{invite,code:String(form.get("code")||"").trim()}:{})}});
        handleEnrollment(result);
      } else if (mode==="employee-activate") {
        const result=await api("/api/enrollment/activate",{method:"POST",body:{email:address,password,code:String(form.get("code")||"").trim()}});
        handleEnrollment(result);
      } else {
        const url = import.meta.env.VITE_SUPABASE_URL;
        const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
        if (!url || !key) throw new Error("Password recovery is not configured. Check frontend/.env.local.");
        const supabase = createClient(url, key, {
          auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false, flowType: "implicit" },
        });
        const { error: resetError } = await supabase.auth.resetPasswordForEmail(address, {
          redirectTo: new URL("/reset-password.html", window.location.origin).href,
        });
        if (resetError) {
          throw new Error("Unable to request a recovery email right now. Check your internet connection or wait before trying again.");
        }
        setNotice("If the email is registered, a recovery link will be sent. Open the newest email once to reset your password.");
      }
    } catch (err) {
      const status=statusFromError(err);
      if(status&&(mode==="login"||mode==="verify")){window.history.replaceState(null,"",window.location.pathname);showStatus(status,err.message);}
      else if(mode==="verify"&&(err?.code==="INVALID_VERIFICATION_LINK"||err?.code==="SESSION_EXPIRED")){
        window.history.replaceState(null,"",window.location.pathname);changeMode("invalid-link");setError(err.message);
      }else setError(err?.message || "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const isRegister = mode==="private-register";
  const isVerify = mode==="verify";
  const isForgot = mode === "forgot";
  const isEmployeeRegister = mode === "employee-register";
  const isActivate = mode === "employee-activate";
  const isEnrollment = isEmployeeRegister || isActivate || isRegister;
  const needsConfirm = isRegister || isEmployeeRegister;
  const statusView=mode==="account-status"?enrollmentViews[accountStatus]:null;
  const invalidLink=mode==="invalid-link";

  return (
    <main className="auth-layout">
      <section className="auth-aside">
        <Brand light />
        <div className="auth-aside-content">
          <p className="eyebrow light-eyebrow">BUSINESS MANAGEMENT</p>
          <h1>Run your business<br />with confidence.</h1>
          <p>One place for your team, stock, transactions and business records.</p>
          <div className="aside-details">
            <div><span className="detail-dot" />One pharmacy, connected devices</div>
            <div><span className="detail-dot" />Role-based account access</div>
            <div><span className="detail-dot" />Secure cloud access</div>
          </div>
        </div>
        <span className="aside-footer">Dosely · Pharmacy management</span>
      </section>
      <section className="auth-main">
        <div className="auth-panel">
          <div className="mobile-brand"><Brand /></div>
          {statusView||invalidLink ? <div className="enrollment-status">
            <div className={"enrollment-symbol "+((statusView?.step===2||statusView?.step===3)?"verified":invalidLink?"invalid":"")}>
              <Icon name={statusView?.step===2||statusView?.step===3?"check":invalidLink?"alert":"mail"}/>
            </div>
            <h2>{statusView?.title||"Verification link unavailable"}</h2>
            <p className="muted">{statusView?.description||"This verification link may have expired, been used, or opened incorrectly. Sign in to check your account's actual status."}</p>
            {statusView?.step===2&&<ol className="enrollment-steps" aria-label="Account setup progress">
              {["Verify email","Owner approval","Account active"].map((label,i)=><li key={label} className={i<statusView.step-1?"complete":i===statusView.step-1?"current":""}><span>{i<statusView.step-1?"✓":i+1}</span>{label}</li>)}
            </ol>}
            <Notice>{error}</Notice>
            {notice&&notice!==statusView?.description&&<Notice kind={["active","awaiting_approval"].includes(accountStatus)?"success":accountStatus==="email_pending"?"info":"error"}>{notice}</Notice>}
            <button className="primary-button" onClick={()=>{window.history.replaceState(null,"",window.location.pathname);changeMode("login");}}>{accountStatus==="awaiting_approval"?"Check approval / sign in":"Back to sign in"}</button>
            {(invalidLink||["email_pending","expired","none"].includes(accountStatus))&&<button className="secondary-button" onClick={()=>changeMode(invite?"private-register":"employee-register")}>{invite?"Return to invited signup":"Return to employee signup"}</button>}
            {accountStatus==="email_pending"&&<p className="muted">If the email is missing or expired, use your original signup details to request a new email. For an invited account, reopen the original invitation or ask the inviting owner for a new one. Check your spam folder.</p>}
          </div> : <>
          <p className="eyebrow">{isVerify ? "EMAIL VERIFICATION" : isRegister ? "PRIVATE INVITATION" : isForgot ? "ACCOUNT RECOVERY" : isEnrollment ? "EMPLOYEE ENROLLMENT" : "WELCOME BACK"}</p>
          <h2>{isVerify ? "Verify your email" : isRegister ? (ownerInvite?"Create owner account":"Create invited account") : isForgot ? "Reset your password" : isEmployeeRegister ? "Join as employee" : isActivate ? "Submit for approval" : "Sign in to Dosely"}</h2>
          <p className="muted">{isVerify ? "Confirm your email to complete your registration." : isRegister ? "Use the exact email address that received the invitation. Your role has already been assigned." : isForgot ? "We'll send a recovery link to your email." : isEmployeeRegister ? "Enter your details and verify your email. Your pharmacy owner will review your application before you can sign in." : isActivate ? "Verify your email, then submit your code within 15 minutes of its creation. Your owner must approve your account." : "Enter your registered email and password."}</p>

          <Notice>{error}</Notice>
          <Notice kind="success">{notice}</Notice>

          <form key={mode} className="auth-form" onSubmit={submit}>
            {(isRegister || isEmployeeRegister) && <>
              <Field label="Your full name" name="fullName" placeholder="First and last name" required minLength={2} maxLength={120} autoComplete="name" />
              <Field label="Phone number" name="phone" type="tel" required minLength={7} maxLength={40} autoComplete="tel" placeholder="+233…" />
            </>}
            {!isVerify && <Field label="Email address" name="email" type="email" required placeholder="you@example.com" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />}
            {(isActivate || (isRegister && ownerInvite)) && <Field label={isActivate?"Invitation code":"Owner verification code"} name="code" required minLength={6} maxLength={6} pattern="[0-9]{6}" inputMode="numeric" autoComplete="one-time-code" placeholder="6-digit code" />}
            {!isForgot && !isVerify && <>
              <div className="field">
                <label htmlFor="auth-password">Password</label>
                <div className="password-field">
                  <input id="auth-password" name="password" type={showPassword ? "text" : "password"} required placeholder={needsConfirm ? "At least 15 characters" : "Enter your password"} autoComplete={needsConfirm ? "new-password" : "current-password"} />
                  <button type="button" onClick={() => setShowPassword(!showPassword)} className="password-toggle" aria-pressed={showPassword}>{showPassword ? "Hide" : "Show"}</button>
                </div>
              </div>
              {needsConfirm && <Field label="Confirm password" name="confirmPassword" type={showPassword ? "text" : "password"} required placeholder="Repeat your password" autoComplete="new-password" />}
            </>}
            {mode === "login" && <button type="button" className="text-link forgot-link" disabled={busy} onClick={() => changeMode("forgot")}>Forgot password?</button>}
            <button type="submit" className="primary-button" disabled={busy}>{busy ? "Please wait…" : isVerify ? "Verify email" : isRegister ? "Create account" : isForgot ? "Send recovery email" : isEmployeeRegister ? "Create employee account" : isActivate ? "Submit for approval" : "Sign in"}</button>
          </form>
          <div className="auth-switch">
            {mode === "login" ? <span>New employees can apply for access. Owners must use a private invitation.</span> :
              <button className="text-link" disabled={busy} onClick={() => {window.history.replaceState(null,"",window.location.pathname);changeMode("login");}}>Back to sign in</button>}
          </div>
          <div className="auth-switch" style={{marginTop:12}}>
            {mode === "login" && <button className="text-link" disabled={busy} onClick={() => changeMode("employee-register")}>Join as employee</button>}
            {isEmployeeRegister && <button className="text-link" disabled={busy} onClick={() => changeMode("employee-activate")}>Have an older invitation code?</button>}
            {isActivate && <button className="text-link" disabled={busy} onClick={() => changeMode("employee-register")}>Need to create an employee account?</button>}
          </div>
          </>}
        </div>
      </section>
    </main>
  );
}

function Status({ value }) {
  const label = {
    checking: "Checking cloud…",
    online: "Cloud reachable",
    unavailable: "Cloud unavailable",
    unknown: "Cloud status unknown",
  }[value];
  return <span className={`status-pill ${value}`} role="status"><i />{label}</span>;
}

function Dashboard({ session:originalSession, onLogout, onSessionExpired, onProfileSaved }) {
  const connection=useSharedStatus(originalSession,onSessionExpired);
  const session={...originalSession,permissions:connection.permissionList,mode:connection.mode};
  const [page, setPage] = useState("overview");
  const [employeeTab,setEmployeeTab]=useState("employees");
  const [inventoryItem,setInventoryItem]=useState(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [cloud, setCloud] = useState("checking");
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [logoutError, setLogoutError] = useState("");
  const { user, workspace, expiresAt } = session;
  const name = user.fullName || user.email;
  const initials = String(name).split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("");
  const modules = moduleItems.filter((item) => item.roles.includes(user.role)&&(!modulePermission[item.target]||allowed(session,modulePermission[item.target])));
  const canOpen=target=>!modulePermission[target]||allowed(session,modulePermission[target]);
  const dashboardAllowed=allowed(session,user.role==="staff"?"sales":"finance");
  const activePage=canOpen(page)?page:"overview";
  const alerts=useAlerts({active:activePage==="alerts",revision:connection.revision,scope:workspace.id+":"+user.id});

  const checkCloud = useCallback(async (signal) => {
    setCloud("checking");
    const status = await getCloudStatus({ signal });
    if (!signal?.aborted) setCloud(status);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    checkCloud(controller.signal);
    function changed() { checkCloud(controller.signal); }
    window.addEventListener("online", changed);
    window.addEventListener("offline", changed);
    return () => {
      controller.abort();
      window.removeEventListener("online", changed);
      window.removeEventListener("offline", changed);
    };
  }, [checkCloud]);

  useEffect(() => {
    if (!Number.isFinite(expiresAt)) return undefined;
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) {
      onSessionExpired();
      return undefined;
    }
    const timer = setTimeout(onSessionExpired, remaining);
    return () => clearTimeout(timer);
  }, [expiresAt, onSessionExpired]);

  async function logout() {
    setLogoutBusy(true);
    setLogoutError("");
    try {
      await api("/api/auth/logout", { method: "POST" });
      onLogout();
    } catch (error) {
      setLogoutError(error.message + " Your cloud session may still be active.");
    } finally {
      setLogoutBusy(false);
    }
  }

  function navigate(next,id=null) {
    if(!canOpen(next))return;
    setInventoryItem(next==="inventory"?id:null);
    if(next==="employees")setEmployeeTab(id==="pending"?"pending":"employees");
    setPage(next);
    setMenuOpen(false);
  }

  return (
    <div className="app-shell">
      <aside className={`sidebar ${menuOpen ? "sidebar-open" : ""}`}>
        <Brand />
        <div className="workspace-block">
          <div className="workspace-icon" aria-hidden="true">{workspace.name?.[0]?.toUpperCase() || "B"}</div>
          <div className="workspace-text"><strong>{workspace.name}</strong><small>Business workspace</small></div>
        </div>
        <nav aria-label="Main navigation" className="nav">
          <p>WORKSPACE</p>
          <button className={page === "overview" ? "nav-active" : ""} onClick={() => navigate("overview")} aria-current={page === "overview" ? "page" : undefined}><NavIcon target="overview"/>Overview</button>
          {["SALES","STOCK","FINANCE","TEAM"].map(group=>modules.some(item=>item.group===group)&&<Fragment key={group}><p>{group}</p>{modules.filter(item=>item.group===group).map(item=><button key={item.target} className={page===item.target?"nav-active":""} onClick={()=>navigate(item.target)} aria-current={page===item.target?"page":undefined}><NavIcon target={item.target}/>{item.label}</button>)}</Fragment>)}
          <p>ACCOUNT</p>
          {user.role==="owner"&&<button className={page==="shared"?"nav-active":""} onClick={()=>navigate("shared")}><NavIcon target="shared"/>Shared access & security</button>}
          {user.role==="owner"&&<button className={page==="notifications"?"nav-active":""} onClick={()=>navigate("notifications")} aria-current={page==="notifications"?"page":undefined}><NavIcon target="notifications"/>Email &amp; notifications</button>}
          {user.role==="owner"&&<button className={page==="backups"?"nav-active":""} onClick={()=>navigate("backups")} aria-current={page==="backups"?"page":undefined}><NavIcon target="backups"/>Backup & recovery</button>}
          <button className={page === "profile" ? "nav-active" : ""} onClick={() => navigate("profile")} aria-current={page === "profile" ? "page" : undefined}><NavIcon target="profile"/>My profile</button>
        </nav>
        <div className="sidebar-bottom">
          <div className="mini-profile"><span className="avatar">{initials}</span><div><strong>{name}</strong><small>{roleName(user.role)}</small></div></div>
          <button className="logout-button" onClick={logout} disabled={logoutBusy}><Icon name="exit"/>{logoutBusy ? "Signing out…" : "Sign out"}</button>
        </div>
      </aside>
      {menuOpen && <button className="mobile-overlay" aria-label="Close menu" onClick={() => setMenuOpen(false)} />}
      <div className="main-area">
        <header className="topbar">
          <div className="topbar-left"><button className="mobile-menu" onClick={() => setMenuOpen(!menuOpen)} aria-label="Toggle navigation" aria-expanded={menuOpen}>Menu</button><span>{{overview:"Overview",alerts:"Alerts",profile:"My profile",shared:"Shared access & security",backups:"Backup & recovery",notifications:"Email & notifications",employees:"Employees",activity:"Activity log",inventory:"Inventory",customers:"Customers","stock-alerts":"Stock alerts",reports:"Business reports",suppliers:"Suppliers",purchases:"Purchases",pos:"Point of sale",sales:"Sales & receipts","daily-sales":"Daily sales","cash-reconcile":"Cash reconciliation",expenses:"Expenses",financial:"Financial report",reconcile:"Stock reconciliation","stock-report":"Stock report"}[page]}</span></div>
          <div className="topbar-right"><span className={"shared-status "+(connection.connected?"ok":"warn")}>{connection.connected?(connection.mode==="cloud"?"Dosely cloud connected":connection.mode==="saas"?"Dosely cloud host connected":connection.mode==="saas-preview"?"SaaS preview connected":connection.mode==="shared"?"Shared host connected":"Local host connected"):"Host unreachable"}</span><Status value={cloud} /><button className="secondary-button compact-button" onClick={() => checkCloud()} disabled={cloud === "checking"}>Recheck</button><AlertButton alerts={alerts} active={activePage==="alerts"} onClick={()=>{if(alerts.counts?.approvals>0)alerts.setKind("approvals");navigate("alerts");}}/></div>
        </header>

        <main className={"main-content phase12-content "+(page==="pos"?"phase12-pos-content":"")}>
          <Notice>{logoutError}</Notice>
          {!connection.connected&&<div className="notice notice-error shared-offline" role="alert">Host unavailable. Do not accept payment or start a new transaction until the host reconnects. An interrupted checkout must be retried with its original reference.</div>}
          {page!==activePage&&<Notice>Access to this page was restricted. Choose an available module.</Notice>}
          {activePage === "alerts" ? <Alerts alerts={alerts} isOwner={user.role==="owner"} navigate={navigate} canInventory={["owner","manager"].includes(user.role)&&allowed(session,"inventory")}/> : activePage === "notifications" && user.role==="owner" ? <Notifications/> : activePage === "shared" && user.role==="owner" ? <Shared session={session} connection={connection}/> : activePage === "backups" && user.role==="owner" ? <Backups mode={connection.mode}/> : activePage === "overview" ? (dashboardAllowed?<Analytics session={session} navigate={navigate} liveRevision={connection.revision}/>:<section className="panel shared-panel"><h1>Welcome, {name.split(" ")[0]}.</h1><p>Choose an available module from the sidebar.</p></section>) : activePage === "customers" ? <Customers liveRevision={connection.revision}/> : activePage === "stock-alerts" ? <StockAlerts navigate={navigate} liveRevision={connection.revision}/> : activePage === "reports" ? <BusinessReports liveRevision={connection.revision}/> : activePage === "pos" ? <PointOfSale session={session} connection={connection}/> : activePage === "sales" ? <SalesPage session={session} liveRevision={connection.revision}/> : activePage === "cash-reconcile" && ["owner","manager"].includes(user.role) ? <CashReconciliation/> : activePage === "daily-sales" && ["owner","manager"].includes(user.role) ? <DailySales/> : activePage === "financial" && ["owner","manager"].includes(user.role) ? <Analytics session={session} navigate={navigate} financial liveRevision={connection.revision}/> : activePage === "expenses" && ["owner","manager"].includes(user.role) ? <Expenses session={session}/> : ["stock-report","reconcile"].includes(activePage) && ["owner","manager"].includes(user.role) ? <StockReport session={session} navigate={navigate} reconcile={activePage==="reconcile"}/> : activePage === "suppliers" && ["owner","manager"].includes(user.role) ? <Suppliers navigate={navigate} session={session}/> : activePage === "purchases" && ["owner","manager"].includes(user.role) ? <Purchases session={session} navigate={navigate}/> : activePage === "inventory" && ["owner","manager"].includes(user.role) ? <Catalogue key={inventoryItem||"catalogue"} initialItemId={inventoryItem} role={user.role} canStock={allowed(session,"stock")} liveRevision={connection.revision} hostUnavailable={connection.ready&&!connection.connected}/> : ["employees","activity"].includes(activePage) && user.role === "owner" ? <Employees initialTab={activePage === "activity" ? "activity" : employeeTab} onChanged={alerts.reload} /> : <>
            <section className="welcome"><div><p className="eyebrow">ACCOUNT</p><h1>My profile</h1><p className="muted">Your current authenticated account details.</p></div></section>
            <section className="panel profile-panel">
              <div className="profile-header"><span className="avatar large-avatar">{initials}</span><div><h2>{name}</h2><p className="muted">{roleName(user.role)}</p></div></div>
              <dl className="profile-grid">
                <div><dt>Full name</dt><dd>{user.fullName || "Not provided"}</dd></div>
                <div><dt>Email</dt><dd>{user.email}</dd></div>
                <div><dt>Employee ID</dt><dd>{user.employeeId || "Not assigned"}</dd></div>
                <div><dt>Role</dt><dd>{roleName(user.role)}</dd></div>
                <div><dt>Workspace</dt><dd>{workspace.name}</dd></div><div><dt>Account access</dt><dd>Signed in on this device</dd></div><div><dt>Cloud connectivity</dt><dd>{cloud==="online"?"Reachable":cloud} · {connection.mode==="cloud"?"business data stored securely in the cloud":connection.mode.startsWith("saas")?"business data isolated on SaaS host":connection.mode==="shared"?"business data stored on shared host":"business data stored locally"}</dd></div>
                <div><dt>Session expiry</dt><dd>{Number.isFinite(expiresAt) ? new Date(expiresAt).toLocaleString() : "Automatically renewed"}</dd></div>
              </dl>
              {user.role!=="owner"&&<p className="muted profile-note">Your owner can edit employee information from Employee management.</p>}
            </section>
            {user.role==="owner"&&<ProfileSettings session={session} onSaved={onProfileSaved}/>}
          </>}
        </main>
      </div>
    </div>
  );
}

export default function App() {
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [initialStatus,setInitialStatus]=useState("");

  const load = useCallback(async (signal) => {
    setLoading(true);
    setError("");
    setInitialStatus("");
    try {
      const link=readEnrollmentLink();
      const active = link.invite||link.hash||link.callbackToken||link.invalid?null:await getSession({ signal });
      if (!signal?.aborted) setSession(active);
    } catch (err) {
      if (!signal?.aborted) {
        const status=statusFromError(err);
        if(status){setSession(null);setInitialStatus(status);}
        else setError(err.message);
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const clearSession = useCallback(() => setSession(null), []);
  const profileSaved = useCallback(profile => setSession(prev=>prev?{...prev,user:{...prev.user,fullName:profile.fullName},workspace:{...prev.workspace,name:profile.pharmacyName}}:prev), []);
  const sessionExpired = useCallback(() => { load(); }, [load]);

  if (loading || error) {
    return <main className="center-screen"><div className="panel loading-panel"><Brand />
      {loading ? <><div className="spinner" role="status" aria-label="Loading" /><h2>Checking your session</h2><p className="muted">Connecting to your Dosely server.</p></> :
        <><h2>Connection unavailable</h2><Notice>{error}</Notice><button className="primary-button" onClick={() => load()}>Try again</button></>}
    </div></main>;
  }

  return session ? <Dashboard session={session} onLogout={clearSession} onSessionExpired={sessionExpired} onProfileSaved={profileSaved} /> : <AuthPage onLogin={setSession} initialStatus={initialStatus} />;
}
