"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase, say } from "../../../lib/supabase";
import { AdminNav, requirePlatformAdmin } from "../admin-shell";
import styles from "../admin.module.css";

// Platform-only screen. Database RPC role checks are the security boundary.
const fmt = (value) => value
  ? new Date(value).toLocaleString("en-PK", {
      timeZone: "Asia/Karachi", dateStyle: "medium", timeStyle: "short"
    }) + " PKT"
  : "Not recorded";
const preview = (value, max = 250) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const PAGE_SIZE = 25;

export default function TenantActivity() {
  const [admin, setAdmin] = useState(null);
  const [tenants, setTenants] = useState([]);
  const [tenantId, setTenantId] = useState("");
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [page, setPage] = useState(0);
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [listLoading, setListLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState("");
  const listSeq = useRef(0);
  const detailSeq = useRef(0);

  useEffect(() => {
    let mounted = true;
    (async () => {
      const guard = await requirePlatformAdmin();
      if (!mounted || !guard) return;
      if (!["platform_owner", "platform_admin"].includes(guard.admin.role)) {
        location.replace("/admin/");
        return;
      }
      const result = await supabase().rpc("wl_platform_activity_summary", { p_tenant_id: null });
      if (!mounted) return;
      if (result.error) {
        setError("Activity is unavailable. Verify migration 0169. " + say(result.error));
      } else {
        const rows = result.data?.tenants || [];
        setTenants(rows);
        const requested = new URLSearchParams(location.search).get("tenant");
        if (requested && rows.some(row => row.tenant_id === requested)) setTenantId(requested);
      }
      setAdmin(guard.admin);
      setLoading(false);
    })().catch(e => { if (mounted) { setError(String(e)); setLoading(false); } });
    return () => { mounted = false; listSeq.current++; detailSeq.current++; };
  }, []);

  const loadConversations = useCallback(async () => {
    const seq = ++listSeq.current;
    if (!admin || !tenantId) { setItems([]); setTotal(0); return; }
    setListLoading(true);
    const result = await supabase().rpc("wl_platform_ai_conversations", {
      p_tenant_id: tenantId,
      p_search: appliedSearch || null,
      p_limit: PAGE_SIZE,
      p_offset: page * PAGE_SIZE
    });
    if (seq !== listSeq.current) return;
    setListLoading(false);
    if (result.error) {
      setItems([]);
      setTotal(0);
      setError(say(result.error));
      return;
    }
    setItems(result.data?.items || []);
    setTotal(Number(result.data?.total || 0));
  }, [admin, tenantId, appliedSearch, page]);

  useEffect(() => { loadConversations(); }, [loadConversations]);

  function chooseTenant(id) {
    listSeq.current++;
    detailSeq.current++;
    setTenantId(id);
    setPage(0);
    setSearch("");
    setAppliedSearch("");
    setItems([]);
    setTotal(0);
    setDetail(null);
    setError("");
    history.replaceState({}, "", "/admin/activity/" + (id ? "?tenant=" + encodeURIComponent(id) : ""));
  }

  async function inspectConversation(item) {
    const seq = ++detailSeq.current;
    setDetail(null);
    setDetailLoading(true);
    const result = await supabase().rpc("wl_platform_ai_conversation", { p_conversation_id: item.id });
    if (seq !== detailSeq.current) return;
    setDetailLoading(false);
    if (result.error) { setError(say(result.error)); return; }
    // Defend against filter changes and accidental cross-tenant presentation.
    if (result.data?.conversation?.tenant_id !== tenantId) {
      setError("Conversation does not belong to the selected tenant.");
      return;
    }
    setDetail(result.data);
  }

  const selected = useMemo(
    () => tenants.find(t => t.tenant_id === tenantId),
    [tenants, tenantId]
  );
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return <div className="shell">
    <AdminNav active="Activity" admin={admin}/>
    <main className="main">
      <div className={styles.head}><div>
        <div className={styles.role}>Platform oversight</div>
        <h1>Customer activity</h1>
        <p>Recorded sign-ins, WatchLog questions and answers, last images and saved reports. Historical page views are not available.</p>
      </div></div>
      {error && <p className="err" role="alert">{error}</p>}
      {loading ? <section className={styles.card}>Loading customer activity…</section> : <>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead><tr><th>Tenant</th><th>Last sign-in</th><th>Prompts / conversations</th><th>Last prompt</th><th>Latest image</th><th>Saved report</th></tr></thead>
            <tbody>{tenants.map(t => <tr key={t.tenant_id}>
              <td><button type="button" className="ghost small" aria-pressed={tenantId === t.tenant_id} onClick={() => chooseTenant(t.tenant_id)}>{t.tenant_name}</button></td>
              <td>{fmt(t.last_successful_sign_in_at)}</td>
              <td>{t.prompt_count} / {t.conversation_count}</td>
              <td>{fmt(t.last_prompt_at)}</td>
              <td>{fmt(t.last_stored_image_at)}</td>
              <td>{t.last_saved_report_date || "Not saved"}</td>
            </tr>)}</tbody>
          </table>
        </div>
        {selected && <>
          <section className={styles.card} style={{ marginTop: 20 }}>
            <div className={styles.actions} style={{ justifyContent: "space-between" }}>
              <h2 style={{ margin: 0 }}>{selected.tenant_name}</h2>
              <a className={styles.link} href={"/admin/tenants/?tenant=" + encodeURIComponent(selected.tenant_id)}>Open customer account</a>
            </div>
            <div className={styles.detailGrid} style={{ marginTop: 16 }}>
              <div className={styles.kv}><small>Last recorded sign-in</small><strong>{fmt(selected.last_successful_sign_in_at)}</strong></div>
              <div className={styles.kv}><small>Last WatchLog question</small><strong>{fmt(selected.last_prompt_at)}</strong></div>
              <div className={styles.kv}><small>Site connection</small><strong>{fmt(selected.last_agent_contact_at)}</strong></div>
            </div>
            <h3>Users</h3>
            <div className={styles.stack}>{(selected.members || []).map(m =>
              <div className={styles.row} key={m.user_id}>
                <strong>{m.email || "Unknown account"} · {m.role}</strong>
                <small>Last recorded sign-in: {fmt(m.last_successful_sign_in_at)}</small>
              </div>
            )}</div>
            <p className="muted">Last sign-in is not proof the user is currently online.</p>
          </section>
          <section className={styles.card} style={{ marginTop: 20 }}>
            <h2>Ask WatchLog conversations</h2>
            <form className={styles.toolbar} onSubmit={e => {
              e.preventDefault();
              detailSeq.current++;
              setDetail(null);
              setPage(0);
              setAppliedSearch(search.trim().slice(0, 120));
            }}>
              <input aria-label="Search prompts or conversations" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search questions, conversation titles"/>
              <button type="submit">Search</button>
              <span className="muted">{total} conversations</span>
            </form>
            {listLoading ? <p className="muted">Loading conversations…</p> :
              <div className={styles.stack}>
                {items.map(item => <button key={item.id} type="button" onClick={() => inspectConversation(item)}
                  style={{ textAlign: "left", cursor: "pointer", padding: 14, borderRadius: 10, border: "1px solid var(--color-line-dark)", background: "var(--color-canvas)", color: "var(--color-white)" }}>
                  <strong>{preview(item.title || "Conversation", 90)}</strong>
                  <small style={{ display: "block", marginTop: 5, color: "var(--color-muted-dark)" }}>{item.user_email || "Unknown user"} · {fmt(item.last_message_at || item.updated_at)} · {item.message_count} messages</small>
                  <div style={{ marginTop: 8 }}>{preview(item.last_user_message, 240) || "No recorded prompt"}</div>
                </button>)}
                {!items.length && <div className={styles.empty}>No conversations found.</div>}
              </div>
            }
            <div className={styles.actions} style={{ marginTop: 15 }}>
              <button type="button" className="ghost small" disabled={page === 0 || listLoading}
                onClick={() => { detailSeq.current++; setDetail(null); setPage(n => n - 1); }}>Previous</button>
              <span className="muted">Page {page + 1} of {pages}</span>
              <button type="button" className="ghost small" disabled={page + 1 >= pages || listLoading}
                onClick={() => { detailSeq.current++; setDetail(null); setPage(n => n + 1); }}>Next</button>
            </div>
          </section>
          {(detailLoading || detail) && <section className={styles.card} style={{ marginTop: 20 }}>
            <h2>Conversation detail</h2>
            {detailLoading ? <p>Loading authorized transcript…</p> : <>
              <p className="muted">{preview(detail?.conversation?.title, 120)} · {detail?.messages?.length || 0} messages</p>
              <div className={styles.stack}>
                {(detail?.messages || []).map(m => <div key={m.id} className={styles.auditItem}>
                  <div className={styles.auditTop}>
                    <strong>{m.role === "user" ? "Customer" : m.role === "assistant" ? "WatchLog" : "Other"}</strong>
                    <small>{fmt(m.created_at)}</small>
                  </div>
                  <div style={{ marginTop: 10, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{m.content || "(No text)"}</div>
                  {!!m.attachments?.length && <small>{m.attachments.length} attachment(s), metadata only</small>}
                </div>)}
              </div>
              <details style={{ marginTop: 15 }}>
                <summary>Internal routing ({detail?.routes?.length || 0})</summary>
                <div className={styles.stack}>{(detail?.routes || []).map(r =>
                  <div key={r.id} className={styles.auditItem}>
                    <strong>{r.route || "Route"} · {r.outcome || "Unknown"}</strong>
                    <small>{fmt(r.created_at)} · {r.latency_ms ?? "?"} ms</small>
                  </div>
                )}</div>
              </details>
            </>}
          </section>}
        </>}
      </>}
    </main>
  </div>;
}
