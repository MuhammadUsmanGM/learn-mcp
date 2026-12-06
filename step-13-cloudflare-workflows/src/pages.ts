function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const BASE_STYLES = `
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    display: grid;
    place-items: center;
    padding: 24px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: #fafafa;
    color: #111827;
  }
  .card {
    width: 100%;
    max-width: 420px;
    background: #ffffff;
    border: 1px solid #e5e7eb;
    border-radius: 12px;
    padding: 28px;
    box-shadow: 0 1px 3px rgba(0,0,0,0.04);
  }
  h1 { margin: 0 0 6px; font-size: 20px; font-weight: 600; }
  p { margin: 0 0 18px; font-size: 14px; color: #4b5563; line-height: 1.45; }
  label { display: block; font-size: 13px; font-weight: 500; margin-bottom: 6px; }
  input, select {
    width: 100%;
    padding: 10px 12px;
    margin-bottom: 14px;
    border: 1px solid #d1d5db;
    border-radius: 8px;
    font-size: 14px;
    background: #ffffff;
    color: #111827;
  }
  button {
    width: 100%;
    padding: 10px 14px;
    border: 0;
    border-radius: 8px;
    background: #111827;
    color: #ffffff;
    font-size: 14px;
    font-weight: 500;
    cursor: pointer;
  }
  button.secondary {
    margin-top: 8px;
    background: #f3f4f6;
    color: #111827;
  }
  .tabs { display: flex; gap: 8px; margin-bottom: 18px; }
  .tabs button { flex: 1; background: #f3f4f6; color: #374151; }
  .tabs button.active { background: #111827; color: #ffffff; }
  .error {
    display: none;
    margin-bottom: 14px;
    padding: 10px 12px;
    border-radius: 8px;
    background: #fef2f2;
    color: #991b1b;
    font-size: 13px;
  }
  .success {
    display: none;
    margin-bottom: 14px;
    padding: 10px 12px;
    border-radius: 8px;
    background: #f0fdf4;
    color: #166534;
    font-size: 13px;
  }
  .scopes {
    margin: 0 0 18px;
    padding-left: 18px;
    font-size: 13px;
    color: #374151;
  }
  .pill {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 500;
    background: #f3f4f6;
    color: #374151;
  }
`;

export function renderSignInPage(_search: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Sign in — Stockroom MCP</title>
  <style>${BASE_STYLES}</style>
</head>
<body>
  <main class="card">
    <h1>Stockroom MCP</h1>
    <p>Sign in or create an account to connect your company.</p>
    <div class="tabs">
      <button type="button" id="tab-signin" class="active">Sign in</button>
      <button type="button" id="tab-signup">Create account</button>
    </div>
    <div id="err" class="error"></div>
    <form id="auth-form">
      <div id="name-wrap" style="display:none;">
        <label for="name">Full name</label>
        <input id="name" name="name" type="text" autocomplete="name" placeholder="Ayesha Khan" />
      </div>
      <label for="email">Work email</label>
      <input id="email" name="email" type="email" required autocomplete="email" placeholder="you@company.com" />
      <label for="password">Password</label>
      <input id="password" name="password" type="password" required minlength="8" autocomplete="current-password" />
      <button type="submit" id="submit-btn">Sign in</button>
    </form>
  </main>
  <script>
    const oauthQuery = window.location.search;
    const params = new URLSearchParams(oauthQuery);
    const nextUrl = params.get("next");
    let mode = "signin";
    const tabSignin = document.getElementById("tab-signin");
    const tabSignup = document.getElementById("tab-signup");
    const nameWrap = document.getElementById("name-wrap");
    const submitBtn = document.getElementById("submit-btn");
    const errBox = document.getElementById("err");

    function setMode(next) {
      mode = next;
      tabSignin.classList.toggle("active", mode === "signin");
      tabSignup.classList.toggle("active", mode === "signup");
      nameWrap.style.display = mode === "signup" ? "block" : "none";
      submitBtn.textContent = mode === "signup" ? "Create account" : "Sign in";
      errBox.style.display = "none";
    }
    tabSignin.onclick = () => setMode("signin");
    tabSignup.onclick = () => setMode("signup");

    document.getElementById("auth-form").onsubmit = async (e) => {
      e.preventDefault();
      errBox.style.display = "none";
      const email = document.getElementById("email").value.trim();
      const password = document.getElementById("password").value;
      const name = document.getElementById("name").value.trim() || email.split("@")[0];

      const endpoint = mode === "signup" ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email";
      const body = mode === "signup" ? { name, email, password } : { email, password };

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        errBox.textContent = data.message || "Authentication failed. Check your email and password.";
        errBox.style.display = "block";
        return;
      }

      if (oauthQuery && oauthQuery.includes("client_id=")) {
        window.location.href = "/api/auth/oauth2/authorize" + oauthQuery;
      } else if (nextUrl && nextUrl.startsWith("/")) {
        window.location.href = nextUrl;
      } else {
        window.location.href = "/";
      }
    };
  </script>
</body>
</html>`;

  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export interface ConsentCompanyOption {
  orgId: string;
  name: string;
  role: string;
  tier: string;
}

export function renderConsentPage(
  searchParams: URLSearchParams,
  companies: ConsentCompanyOption[] = [],
  activeOrgId?: string | null
): Response {
  const clientId = escapeHtml(searchParams.get("client_id") ?? "MCP Client");
  const scopeRaw = searchParams.get("scope") ?? "openid profile email";
  const scopes = scopeRaw
    .split(/\s+/)
    .filter(Boolean)
    .map((s) => `<li>${escapeHtml(s)}</li>`)
    .join("");

  let companySection = "";
  if (companies.length > 1) {
    const options = companies
      .map((c) => {
        const selected = c.orgId === activeOrgId ? " selected" : "";
        return `<option value="${escapeHtml(c.orgId)}"${selected}>${escapeHtml(c.name)} (${escapeHtml(c.role)}, ${escapeHtml(c.tier)})</option>`;
      })
      .join("");
    companySection = `
      <label for="company-select">Company for this connection</label>
      <select id="company-select" name="company">${options}</select>
    `;
  } else if (companies.length === 1) {
    const only = companies[0];
    companySection = `
      <p>Connecting as <strong>${escapeHtml(only.name)}</strong> <span class="pill">${escapeHtml(only.role)} · ${escapeHtml(only.tier)}</span></p>
    `;
  }

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Authorize — Stockroom MCP</title>
  <style>${BASE_STYLES}</style>
</head>
<body>
  <main class="card">
    <h1>Authorize access</h1>
    <p><strong>${clientId}</strong> wants to connect to your Stockroom workspace with these scopes:</p>
    <ul class="scopes">${scopes}</ul>
    ${companySection}
    <div id="err" class="error"></div>
    <button type="button" id="approve">Allow access</button>
    <button type="button" id="deny" class="secondary">Deny</button>
  </main>
  <script>
    const oauthQuery = window.location.search.replace(/^\\?/, "");
    const errBox = document.getElementById("err");
    const selectEl = document.getElementById("company-select");

    async function decide(accept) {
      errBox.style.display = "none";

      if (accept && selectEl) {
        const pickRes = await fetch("/api/select-company", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ orgId: selectEl.value }),
        });
        if (!pickRes.ok) {
          const pickData = await pickRes.json().catch(() => ({}));
          errBox.textContent = pickData.error || "Could not select company.";
          errBox.style.display = "block";
          return;
        }
      }

      const res = await fetch("/api/auth/oauth2/consent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ accept, oauth_query: oauthQuery }),
      });
      const data = await res.json().catch(() => ({}));
      const target = data.uri || data.redirectURI || data.url;
      if (!res.ok || !target) {
        errBox.textContent = data.message || "Could not complete authorization.";
        errBox.style.display = "block";
        return;
      }
      window.location.href = target;
    }

    document.getElementById("approve").onclick = () => decide(true);
    document.getElementById("deny").onclick = () => decide(false);
  </script>
</body>
</html>`;

  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export function renderAcceptInvitePage(
  invitationId: string,
  signedInEmail: string | null
): Response {
  const safeId = escapeHtml(invitationId);
  const bodyContent = signedInEmail
    ? `
      <p>Signed in as <strong>${escapeHtml(signedInEmail)}</strong>.</p>
      <div id="err" class="error"></div>
      <div id="ok" class="success"></div>
      <form id="invite-form">
        <label for="invite-id">Invitation ID</label>
        <input id="invite-id" name="invitationId" type="text" required value="${safeId}" placeholder="inv_..." />
        <button type="submit">Accept invitation</button>
      </form>
      <script>
        const errBox = document.getElementById("err");
        const okBox = document.getElementById("ok");
        document.getElementById("invite-form").onsubmit = async (e) => {
          e.preventDefault();
          errBox.style.display = "none";
          okBox.style.display = "none";
          const id = document.getElementById("invite-id").value.trim();
          const res = await fetch("/api/accept-invite", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({ invitationId: id }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data.ok) {
            errBox.textContent = data.error || "Could not accept invitation.";
            errBox.style.display = "block";
            return;
          }
          okBox.textContent = "Joined company " + data.orgId + " as " + data.role + ". Reconnect your MCP client to choose this company.";
          okBox.style.display = "block";
        };
      </script>
    `
    : `
      <p>Sign in with the email address that received this invitation first.</p>
      <a href="/sign-in?next=${encodeURIComponent(`/accept-invite?id=${invitationId}`)}">
        <button type="button">Go to sign in</button>
      </a>
    `;

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Accept Invitation — Stockroom MCP</title>
  <style>${BASE_STYLES}</style>
</head>
<body>
  <main class="card">
    <h1>Company invitation</h1>
    ${bodyContent}
  </main>
</body>
</html>`;

  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
