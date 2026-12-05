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
    max-width: 400px;
    background: #ffffff;
    border: 1px solid #e5e7eb;
    border-radius: 12px;
    padding: 28px;
    box-shadow: 0 1px 3px rgba(0,0,0,0.04);
  }
  h1 { margin: 0 0 6px; font-size: 20px; font-weight: 600; }
  p { margin: 0 0 20px; font-size: 14px; color: #4b5563; line-height: 1.45; }
  label { display: block; font-size: 13px; font-weight: 500; margin-bottom: 6px; }
  input {
    width: 100%;
    padding: 10px 12px;
    margin-bottom: 14px;
    border: 1px solid #d1d5db;
    border-radius: 8px;
    font-size: 14px;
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
  .scopes {
    margin: 0 0 18px;
    padding-left: 18px;
    font-size: 13px;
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
    <p>Sign in or create an account to connect your company notes.</p>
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

export function renderConsentPage(searchParams: URLSearchParams): Response {
  const clientId = escapeHtml(searchParams.get("client_id") ?? "MCP Client");
  const scopeRaw = searchParams.get("scope") ?? "openid profile email";
  const scopes = scopeRaw
    .split(/\s+/)
    .filter(Boolean)
    .map((s) => `<li>${escapeHtml(s)}</li>`)
    .join("");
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
    <p><strong>${clientId}</strong> wants to access your Stockroom account notes with these scopes:</p>
    <ul class="scopes">${scopes}</ul>
    <div id="err" class="error"></div>
    <button type="button" id="approve">Allow access</button>
    <button type="button" id="deny" class="secondary">Deny</button>
  </main>
  <script>
    const oauthQuery = window.location.search.replace(/^\\?/, "");
    const errBox = document.getElementById("err");

    async function decide(accept) {
      errBox.style.display = "none";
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
