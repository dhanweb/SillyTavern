// An open connected page keeps its access session alive, even without user input.
// Suspended/offline pages stop making contact and expire on the server.
let timer;
let running = false;
let disabled = false;

function loginAgain() {
    if (disabled) return;
    disabled = true;
    clearTimeout(timer);
    location.assign('/access/login?next=' + encodeURIComponent(location.pathname + location.search + location.hash));
}

async function heartbeat() {
    if (running || disabled) return;
    running = true;
    clearTimeout(timer);
    let interval = 5000;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
        const response = await fetch('/access/session', {
            method: 'POST', headers: { 'X-Access-Presence': '1' },
            cache: 'no-store', signal: controller.signal,
        });
        if (response.status === 401) return loginAgain();
        if (response.status === 404 || response.status === 403) {
            // Legacy Basic Auth or native accounts are still available when form login is off.
            disabled = true;
            return;
        }
        if (response.ok) {
            const data = await response.json();
            if (!data.enabled) {
                disabled = true;
                return;
            }
            interval = Math.max(250, data.heartbeatSeconds * 1000);
            const logout = document.getElementById('access_logout_button');
            if (logout) logout.hidden = false;
        }
    } catch { /* Reconnect without treating a temporary network loss as a logout. */ } finally {
        clearTimeout(timeout);
        running = false;
        if (!disabled) timer = setTimeout(heartbeat, interval);
    }
}

document.getElementById('access_logout_button')?.addEventListener('click', async () => {
    const response = await fetch('/access/logout', { method: 'POST', headers: { 'X-Access-Presence': '1' } });
    if (response.ok || response.status === 401) loginAgain();
});
window.addEventListener('online', heartbeat);
window.addEventListener('pageshow', heartbeat);
document.addEventListener('visibilitychange', () => { if (!document.hidden) void heartbeat(); });
void heartbeat();
