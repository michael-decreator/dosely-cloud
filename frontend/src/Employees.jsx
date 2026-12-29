import { Select, MetricIcon } from "./UI";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, passwordError } from "./api";
import "./Employees.css";

const labels = { owner:"Owner", manager:"Manager", staff:"Staff", active:"Active", suspended:"Suspended",
  pending:"Awaiting signup", awaiting_approval:"Awaiting approval", deactivated:"Deactivated", expired:"Expired", cancelled:"Cancelled" };
const actions = { employee_invited:"Employee invited", employee_updated:"Employee updated",
  invitation_accepted:"Invitation accepted", employee_approved:"Employee approved", invitation_rejected:"Invitation rejected", invitation_cancelled:"Invitation cancelled" };
const dateText = (value) => value ? new Date(value).toLocaleString() : "—";

function Badge({ value }) {
  return <span className={`employee-badge employee-${value}`}>{labels[value] || value}</span>;
}
function Field({ label, children, ...props }) {
  return <label className="field"><span>{label}</span>{children || <input {...props} />}</label>;
}
function ChangeDetails({ data }) {
  if (!data) return <span className="muted">—</span>;
  const fields = { fullName:"Name", email:"Email", role:"Role", status:"Status" };
  return <dl className="audit-values">{Object.entries(data).map(([key,value]) =>
    <div key={key}><dt>{fields[key] || key}</dt><dd>{labels[value] || String(value ?? "—")}</dd></div>
  )}</dl>;
}

export default function Employees({ initialTab = "employees", onChanged }) {
  const [directory, setDirectory] = useState({ snapshot:null, refreshedAt:null });
  const [tab, setTab] = useState(initialTab);
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [directoryError,setDirectoryError]=useState("");
  const [message, setMessage] = useState("");
  const [warning, setWarning] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [query, setQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");

  const generation=useRef(0), mutating=useRef(false), formSection=useRef(null), approvalSection=useRef(null), refreshDirectory=useRef(null);
  useEffect(() => {
    let alive=true,controller;
    async function load(){
      if(mutating.current)return;
      const ticket=++generation.current;
      controller?.abort();controller=new AbortController();
      try{
        const data=await api("/api/employees",{signal:controller.signal});
        if(!data.snapshot||!Array.isArray(data.snapshot.invitations))throw new Error("Employee directory unavailable. Check the cloud deployment.");
        if(alive&&ticket===generation.current){setDirectory(data);setDirectoryError("");}
      }catch(err){if(alive&&ticket===generation.current)setDirectoryError(err.message);}
      finally{if(alive&&ticket===generation.current)setLoading(false);}
    }
    refreshDirectory.current=load;load();
    const refresh=()=>load(), timer=setInterval(refresh,30000);
    window.addEventListener("focus",refresh);window.addEventListener("online",refresh);
    return()=>{alive=false;refreshDirectory.current=null;controller?.abort();clearInterval(timer);window.removeEventListener("focus",refresh);window.removeEventListener("online",refresh);};
  }, []);
  useEffect(() => { setTab(initialTab); }, [initialTab]);
  useEffect(()=>{if(form)formSection.current?.scrollIntoView?.({block:"start",behavior:"smooth"});},[form]);

  const employees = directory.snapshot?.employees || [];
  const invitations = directory.snapshot?.invitations || [];
  const activity = directory.snapshot?.activity || [];
  const match = (item) => [item.fullName,item.email,item.phone,item.employeeId].some(value =>
    String(value || "").toLowerCase().includes(query.trim().toLowerCase()));
  const filteredEmployees = useMemo(() => employees.filter(item => match(item) &&
    (roleFilter === "all" || item.role === roleFilter) &&
    (statusFilter === "all" || item.status === statusFilter)), [employees,query,roleFilter,statusFilter]);
  const pending=invitations.filter(i=>i.status==="awaiting_approval");
  const filteredInvitations = invitations.filter(i=>match(i)&&i.status!=="awaiting_approval");
  const review=()=>{setTab("pending");setQuery("");approvalSection.current?.scrollIntoView?.({block:"start",behavior:"smooth"});};

  function open(kind, item = null) {
    setForm({ kind,item });
    setError("");
    setMessage("");
    setWarning("");
    setInviteCode("");
  }

  async function submit(event) {
    event.preventDefault();
    if (busy || !form) return;
    const element = event.currentTarget;
    const fields = new FormData(element);
    const password = String(fields.get("password") || "");
    const issue = passwordError(password);
    if (issue) { setError(issue); return; }
    const body = { password };
    if (["update","cancel"].includes(form.kind)) body.reason = String(fields.get("reason") || "").trim();
    if (["invite","update","approve"].includes(form.kind)) body.role = fields.get("role");
    if (form.kind === "update") body.fullName = String(fields.get("fullName") || "").trim();
    if (form.kind === "invite") body.email = String(fields.get("email") || "").trim();
    if (["update","cancel","approve"].includes(form.kind)) body.targetId = form.item.id;
    if (form.kind === "update") body.status = fields.get("status");

    mutating.current=true;++generation.current;
    setBusy(true); setError(""); setMessage(""); setWarning("");
    try {
      const data = await api("/api/employees/" + (form.kind==="invite"?"direct-invite":form.kind), { method:"POST", body });
      setDirectory(data);setDirectoryError("");
      onChanged?.();
      setMessage(data.message);
      setWarning(data.warning || "");
      setForm(null);
      if(form.kind==="invite")setTab("invitations");
      if (data.invitationCode) setInviteCode(data.invitationCode);
    } catch (err) {
      setError(err.message);
      // No automatic retry: a cloud action might have committed before a timeout.
      const input = element.elements.namedItem("password");
      if (input) input.value = "";
    } finally { mutating.current=false;setBusy(false); }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(inviteCode);
      setMessage("Owner verification code copied. Share it privately with the invited owner.");
    } catch {
      setMessage("Select the entire code and copy it manually.");
    }
  }

  const formTitles = { refresh:"Refresh employee directory", invite:"Invite employee", update:"Edit employee", cancel:form?.item?.status==="awaiting_approval"?"Reject approval request":"Cancel invitation", approve:"Approve employee" };

  return <section className="employees-page">
    <div className="welcome">
      <div><h1>Employee management</h1><p className="muted">Manage staff accounts, invitations and access.</p></div>
      <div className="employee-actions">
        <button className="secondary-button" disabled={busy || loading} onClick={() => refreshDirectory.current?.()}>Refresh from cloud</button>
        <button className="primary-button employee-primary" disabled={busy || loading} onClick={() => open("invite")}>Add employee</button>
      </div>
    </div>

    {error && <div className="notice notice-error" role="alert">{error}</div>}
    {message && <div className="notice notice-success" role="status">{message}</div>}
    {warning && <div className="notice notice-error" role="alert">{warning}</div>}

    <section className="panel employee-approval-panel" ref={approvalSection} aria-labelledby="approval-heading">
      <div className="section-heading"><div><h2 id="approval-heading">Incoming employee requests {directory.snapshot&&!directoryError? `(${pending.length})`:""}</h2>
        <p className="muted">Review email-verified applicants and choose their Staff or Manager role before granting access.</p></div>
        <button className="secondary-button" disabled={busy||loading} onClick={()=>refreshDirectory.current?.()}>Refresh requests</button>
      </div>
      {directoryError&&<div className="notice notice-error" role="alert">Could not refresh requests. {directoryError} {directory.snapshot?"Showing the last successful snapshot.":""}</div>}
      {!directory.snapshot?(loading?<p role="status">Loading incoming requests…</p>:<p className="muted">Request count unavailable. Refresh requests to try again.</p>):pending.length===0?<p className="muted">{directoryError?"No requests in the last successful snapshot.":"No verified employees awaiting approval."}</p>:
        <div className="employee-scroll"><table className="employee-table"><thead><tr><th>Name / email / phone</th><th>Requested at</th><th>Status</th><th>Actions</th></tr></thead><tbody>
          {pending.map(i=><tr key={i.id}><td><strong>{i.fullName}</strong><small>{i.email}</small>{i.phone&&<small>{i.phone}</small>}</td><td>{dateText(i.requestedAt)}</td><td><Badge value={i.status}/></td><td><div className="employee-actions"><button className="primary-button employee-primary" disabled={busy||!!directoryError} aria-label={`Approve ${i.fullName}`} onClick={()=>open("approve",i)}>Approve</button><button className="secondary-button" disabled={busy||!!directoryError} aria-label={`Reject ${i.fullName}`} onClick={()=>open("cancel",i)}>Reject</button></div></td></tr>)}
        </tbody></table></div>}
    </section>

    {inviteCode && <section className="panel invite-code-panel">
      <h2>Owner verification code</h2>
      <p className="muted">Send this six-digit code separately to the invited owner. It is not included in their invitation email. They must use the emailed signup link, enter this code and verify their email within 15 minutes. An owner has all your privileges.</p>
      <label className="field"><span>Owner verification code</span><input readOnly value={inviteCode} onFocus={e=>e.target.select()} /></label>
      <div className="employee-actions"><button className="primary-button employee-primary" onClick={copy}>Copy invitation code</button><button className="secondary-button" onClick={() => setInviteCode("")}>Close</button></div>
    </section>}

    {form && <section ref={formSection} className="panel employee-form-panel">
      <div className="section-heading"><div><h2>{formTitles[form.kind]}</h2>
        <p className="muted">{form.kind === "refresh" ? "Confirm your password to download the current roster." :
          form.kind === "cancel" ? `Reject or cancel the invitation for ${form.item.fullName} · ${form.item.email}.` :
          form.kind === "approve" ? `Approve ${form.item.fullName} · ${form.item.email}. Choose their role. This grants access to your pharmacy.` :
          form.kind === "invite" ? "Send a private signup link with a preassigned role. Once the recipient verifies the exact invited email, they can sign in without further approval." :
          `Editing ${form.item.employeeId} · ${form.item.email}`}</p></div>
        <button className="secondary-button compact-button" disabled={busy} onClick={() => {setForm(null);setError("");}}>Close</button>
      </div>
      <form className="employee-form" key={form.kind + (form.item?.id || "")} onSubmit={submit}>
        {["invite","update","approve"].includes(form.kind) && <>
          {form.kind==="update" && <Field label="Full name" name="fullName" required minLength={2} maxLength={120} defaultValue={form.item?.fullName || ""}/>}
          {form.kind === "invite" && <Field label="Invited email" name="email" type="email" required autoComplete="off"/>}
          <Field label="Role"><Select name="role" defaultValue={form.item?.role || "staff"}><option value="staff">Staff</option><option value="manager">Manager</option>{form.kind==="invite"&&<option value="owner">Owner (full access)</option>}</Select></Field>
          {form.kind==="invite"&&<p className="muted">Owner invitations grant full access, including managing employees and inviting other owners. A separate six-digit code is required.</p>}
        </>}
        {form.kind === "update" && <Field label="Account status"><Select name="status" defaultValue={form.item.status}><option value="active">Active</option><option value="suspended">Suspended</option></Select></Field>}
        {["update","cancel"].includes(form.kind) && <Field label="Reason for change"><textarea name="reason" required minLength={3} maxLength={500} rows={3} placeholder="Explain why this change is needed."/></Field>}
        <Field label="Your owner password" name="password" type="password" required autoComplete="current-password" />
        <p className="muted">Changes require an internet connection and your current owner password.</p>
        <button type="submit" className="primary-button" disabled={busy}>{busy ? "Working…" : formTitles[form.kind]}</button>
      </form>
    </section>}

    <div className="directory-status">
      {loading ? "Loading employee directory…" : directory.refreshedAt ?
        `Last checked: ${dateText(directory.snapshot?.generatedAt || directory.refreshedAt)}. Refresh to verify current accounts.` :
        directory.snapshot ? "Cloud directory loaded." : "No employee directory loaded. Refresh from cloud to load your team."}
    </div>

    {directory.snapshot && <>
      <div className="summary-grid">
        <article className="panel summary-panel"><MetricIcon label="Team members"/><p>Team members</p><strong>{employees.length}</strong><span>Includes the owner</span></article>
        <article className="panel summary-panel"><MetricIcon label="Active accounts"/><p>Active accounts</p><strong className="positive">{employees.filter(e=>e.status==="active").length}</strong><span>Last verified directory</span></article>
        <article className="panel summary-panel"><MetricIcon label="Pending invitations"/><p>Pending invitations</p><strong>{invitations.filter(i=>i.status==="pending" && Date.parse(i.expiresAt)>Date.now()).length+pending.length}</strong><span>{pending.length? <button className="text-link" onClick={review}>Review {pending.length} awaiting approval</button>:"Awaiting employee response"}</span></article>
      </div>
      <section className="panel employee-table-panel">
        <nav className="employee-tabs" aria-label="Employee sections">
          {[["employees","Employees"],["invitations","Invitations"],["pending",`Pending approvals (${directoryError?"—":pending.length})`],["activity","Activity log"]].map(([value,title]) =>
            <button key={value} className={tab===value?"employee-tab-active":""} onClick={()=>value==="pending"?review():setTab(value)} aria-current={tab===value?"page":undefined}>{title}</button>
          )}
        </nav>
        {["employees","invitations"].includes(tab) && <div className="employee-filters">
          <input aria-label="Search employees" type="search" placeholder="Search name, email or ID" value={query} onChange={e=>setQuery(e.target.value)}/>
          {tab==="employees" && <>
            <Select aria-label="Filter by role" value={roleFilter} onChange={e=>setRoleFilter(e.target.value)}><option value="all">All roles</option><option value="owner">Owner</option><option value="manager">Manager</option><option value="staff">Staff</option></Select>
            <Select aria-label="Filter by status" value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}><option value="all">All statuses</option><option value="active">Active</option><option value="suspended">Suspended</option><option value="pending">Pending</option><option value="deactivated">Deactivated</option></Select>
          </>}
        </div>}

        {tab==="employees" && <div className="employee-scroll"><table className="employee-table"><thead><tr>
          <th>Name / email</th><th>ID</th><th>Role</th><th>Status</th><th>Actions</th></tr></thead><tbody>
          {filteredEmployees.map(e=><tr key={e.id}>
            <td><strong>{e.fullName}</strong><small>{e.email}</small>{e.phone&&<small>{e.phone}</small>}</td><td>{e.employeeId}</td><td><Badge value={e.role}/></td><td><Badge value={e.status}/></td>
            <td>{e.role==="owner" ? <span className="muted">Owner</span> :
              ["active","suspended"].includes(e.status) ? <button className="text-link" disabled={busy} onClick={()=>open("update",e)}>Edit</button> : <span className="muted">Unavailable</span>}</td>
          </tr>)}
          {!filteredEmployees.length && <tr><td colSpan={5} className="employee-empty">No matching employees.</td></tr>}
        </tbody></table></div>}

        {tab==="invitations" && <div className="employee-scroll"><table className="employee-table"><thead><tr>
          <th>Name / email</th><th>ID / role</th><th>Status</th><th>{tab==="pending"?"Requested at":"Expires / requested"}</th><th>Actions</th></tr></thead><tbody>
          {filteredInvitations.map(i=>{
            const status=i.status==="pending" && Date.parse(i.expiresAt)<=Date.now()?"expired":i.status;
            return <tr key={i.id}><td><strong>{i.fullName}</strong><small>{i.email}</small>{i.phone&&<small>{i.phone}</small>}</td><td>{i.employeeId}<small>{labels[i.role]}</small></td>
              <td><Badge value={status}/></td><td>{dateText(status==="awaiting_approval"?i.requestedAt:i.expiresAt)}</td><td>{status==="awaiting_approval"?<div className="employee-actions"><button className="primary-button employee-primary" disabled={busy} aria-label={`Approve ${i.fullName}`} onClick={()=>open("approve",i)}>Approve</button><button className="secondary-button" disabled={busy} aria-label={`Reject ${i.fullName}`} onClick={()=>open("cancel",i)}>Reject</button></div>:["pending","expired"].includes(status)?
              <button className="text-link" disabled={busy} onClick={()=>open("cancel",i)}>Cancel</button>:<span className="muted">—</span>}</td></tr>;
          })}
          {!filteredInvitations.length && <tr><td colSpan={5} className="employee-empty">{tab==="pending"?"No employees awaiting approval.":"No matching invitations."}</td></tr>}
        </tbody></table></div>}

        {tab==="pending" && <p className="employee-empty">Incoming requests are shown above. <button className="text-link" onClick={review}>Go to requests</button></p>}
        {tab==="activity" && <div className="employee-activity">
          <p className="muted">Most recent 100 employee changes from the cloud, as last downloaded. Each entry is recorded when the cloud action commits.</p>
          {activity.map(a=><article key={a.id} className="audit-row">
            <div className="audit-heading"><div><h3>{actions[a.action] || a.action}</h3><p>{a.targetName} · {a.targetEmployeeId}</p></div><time>{dateText(a.createdAt)}</time></div>
            <p><strong>Performed by:</strong> {a.actorName} ({a.actorEmployeeId}, {labels[a.actorRole]})</p>
            <p><strong>Reason:</strong> {a.reason}</p>
            <details><summary>View change details</summary><div className="audit-grid"><div><h4>Before</h4><ChangeDetails data={a.before}/></div><div><h4>After</h4><ChangeDetails data={a.after}/></div></div></details>
          </article>)}
          {!activity.length && <p className="employee-empty">No employee activity yet.</p>}
        </div>}
      </section>
    </>}
  </section>;
}
