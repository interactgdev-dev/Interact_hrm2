# Public Careers via Cloudflare Tunnel (option 1)

**Why:** `hrm.ig.com` only exists on office DNS → `192.168.10.98`. Phones / public internet get *“server IP address cannot be found”*. WordPress (`interactglobals.com`) is public, so the iframe needs a **public** HTTPS hostname.

**Approach:** Cloudflare Tunnel from production **10.98** → `https://careers.interactglobals.com` (no public IP / firewall hole required). App `middleware.ts` blocks admin/employee routes on that host.

## Prerequisites

1. Domain `interactglobals.com` managed in **Cloudflare** (or a CNAME that can point at a Cloudflare tunnel).
2. SSH access to **10.98** (with backup policy if you change PM2/nginx).
3. HRM already running locally (PM2 `interact-hrm` on port **3000** is the usual target).

## Steps (once)

### A. Cloudflare Zero Trust / Tunnel

1. Cloudflare Dashboard → **Zero Trust** → **Networks** → **Tunnels** → Create tunnel  
   Name: `interact-hrm-careers`
2. Install `cloudflared` on **10.98** (Linux amd64 binary or package).
3. Run the install/token command Cloudflare shows, **or** use config file  
   (see `deploy/cloudflared-careers.yml.example`).
4. Public hostname:
   - **Subdomain:** `careers`
   - **Domain:** `interactglobals.com`
   - **Service:** `http://127.0.0.1:3000`  
     (or `https://127.0.0.1:8443` if that is how TLS is terminated on box)
5. DNS: ensure `careers.interactglobals.com` is **Proxied** (orange cloud).

### B. HRM env on 10.98

In app `.env` / `.env.local` (then `pm2 restart interact-hrm`):

```bash
CAREERS_PUBLIC_HOSTS=careers.interactglobals.com
# optional override; defaults already allow WP:
# CAREERS_FRAME_ANCESTORS='self' https://interactglobals.com https://www.interactglobals.com
```

Deployed code already includes host lock middleware + iframe snippet pointing at the public host.

### C. WordPress iframe

Elementor HTML on `https://interactglobals.com/apply-for-job/` must use:

```js
var ALLOWED_HRM_ORIGINS = ["https://careers.interactglobals.com"];
// iframe default src:
// src="https://careers.interactglobals.com/careers?embed=1"
```

Use the file `deploy/wordpress-apply-for-job-iframe.html` from this repo (already set to the public host).

### D. Verify

| Check | Expect |
|--------|--------|
| Phone browser → `https://careers.interactglobals.com/careers?embed=1` | Job list loads |
| Same → `/auth` or `/employee-dashboard` | **404** (middleware) |
| WP apply page on mobile | Iframe shows jobs |
| Office `https://hrm.ig.com` | Full HRM unchanged |

## Security notes

- Tunnel publishes only what Cloudflare routes; middleware adds a second lock so `/admin`, attendance, etc. return 404 on the public host.
- Keep `frame-ancestors` limited to Interact Global WordPress origins.
- Do **not** point the tunnel at Mongo or expose DB ports.

## Rollback

```bash
sudo systemctl stop cloudflared
# optional: delete DNS CNAME careers
```

Office HRM (`hrm.ig.com`) keeps working on LAN.
