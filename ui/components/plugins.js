/**
 * Plugins View — Security plugin pipeline with per-plugin stats and config.
 *
 * Strangler fig: install form + grid + toolbar migrated to TS primitives
 * in src/views/plugins/. Legacy renderers below stay for the source-tree
 * fallback (no Vite build) and bail when the TS view has mounted.
 */
import { api } from '../services/api.js';
import { toast } from '../services/toast.js';
import { escapeHtml as esc } from '../src/ui/escape';

let _tsMounted = false;

const RING_COLORS = {
    ingress: 'rose',
    pre_flight: 'amber',
    routing: 'sky',
    post_flight: 'violet',
    background: 'teal',
};

const RING_STYLES = {
    rose: 'text-rose-400 bg-rose-500/10',
    amber: 'text-amber-400 bg-amber-500/10',
    sky: 'text-sky-400 bg-sky-500/10',
    violet: 'text-violet-400 bg-violet-500/10',
    teal: 'text-teal-400 bg-teal-500/10',
    slate: 'text-slate-400 bg-slate-500/10',
};

export async function initPlugins() {
    await renderPluginList().catch(() => {});

    // Take over with the TS view (toolbar + install form + grid). Bare
    // path lets Vite resolve to the .ts source at build; the source-tree
    // fallback gets a 404 here and the legacy listeners stay live.
    import('../src/views/plugins/index')
        .then(({ mountPluginsView }) => {
            _tsMounted = true;
            mountPluginsView(
                {
                    grid: document.getElementById('plugins-grid'),
                    formHost: document.getElementById('plugin-install-form-host'),
                    rollbackBtn: document.getElementById('rollback-plugins-btn'),
                    installToggle: document.getElementById('install-plugin-toggle-btn'),
                    reloadBtn: document.getElementById('reload-plugins-btn'),
                },
                {
                    api: {
                        fetchPlugins: api.fetchPlugins,
                        fetchPluginStats: api.fetchPluginStats,
                        togglePlugin: api.togglePlugin,
                        installPlugin: api.installPlugin,
                        uninstallPlugin: api.uninstallPlugin,
                        rollbackPlugins: api.rollbackPlugins,
                        reloadPlugins: api.reloadPlugins,
                    },
                    toast,
                }
            );
        })
        .catch(() => {
            // No TS chunk available — legacy listeners already wired below.
        });

    // Reload button
    const btn = document.getElementById('reload-plugins-btn');
    if (btn) {
        btn.addEventListener('click', async () => {
            btn.textContent = 'Reloading...';
            btn.disabled = true;
            try {
                await api.reloadPlugins();
                await renderPluginList();
                toast('Plugins hot-swapped', 'success');
            } catch (e) {
                console.error('Plugin reload failed:', e);
                toast(`Plugin reload failed: ${e.message || e}`, 'error');
            }
            btn.textContent = 'Reload';
            btn.disabled = false;
        });
    }

    // Rollback button
    const rollbackBtn = document.getElementById('rollback-plugins-btn');
    if (rollbackBtn) {
        rollbackBtn.addEventListener('click', async () => {
            const { confirm } = await import('../src/ui');
            const ok = await confirm({
                title: 'Rollback plugin configuration',
                message: 'Revert to the previous plugin configuration snapshot? Any changes made since will be lost.',
                confirmLabel: 'Rollback',
                danger: true,
            });
            if (!ok) return;
            rollbackBtn.textContent = 'Rolling back...';
            rollbackBtn.disabled = true;
            try {
                await api.rollbackPlugins();
                await renderPluginList();
                toast('Plugin configuration rolled back', 'success');
            } catch (e) {
                console.error('Rollback failed:', e);
                toast(`Rollback failed: ${e.message || e}`, 'error');
            }
            rollbackBtn.textContent = 'Rollback';
            rollbackBtn.disabled = false;
        });
    }

    // Install form toggle
    const installToggle = document.getElementById('install-plugin-toggle-btn');
    const installForm = document.getElementById('plugin-install-form');
    if (installToggle && installForm) {
        installToggle.addEventListener('click', () => {
            installForm.classList.toggle('hidden');
        });
    }

    // Install cancel
    const cancelBtn = document.getElementById('install-cancel-btn');
    if (cancelBtn && installForm) {
        cancelBtn.addEventListener('click', () => installForm.classList.add('hidden'));
    }

    // Install submit
    const submitBtn = document.getElementById('install-submit-btn');
    if (submitBtn) {
        // Clear the inline error on first keystroke after a failed submit.
        ['install-name', 'install-entrypoint'].forEach((id) => {
            document.getElementById(id)?.addEventListener('input', () => _clearPluginFieldError(id));
        });

        submitBtn.addEventListener('click', async () => {
            const name = document.getElementById('install-name')?.value?.trim() || '';
            const hook = document.getElementById('install-hook')?.value;
            const entrypoint = document.getElementById('install-entrypoint')?.value?.trim() || '';
            const timeout = parseInt(document.getElementById('install-timeout')?.value || '500');
            const failPolicy = document.getElementById('install-fail-policy')?.value || 'open';
            const description = document.getElementById('install-description')?.value?.trim() || '';

            let firstInvalid = null;
            if (!name) {
                _setPluginFieldError('install-name', 'Required.');
                firstInvalid = firstInvalid || 'install-name';
            } else if (!/^[a-z_][a-z0-9_]*$/i.test(name)) {
                _setPluginFieldError(
                    'install-name',
                    'Use letters, digits or underscore. Must start with a letter or underscore (Python module convention).'
                );
                firstInvalid = firstInvalid || 'install-name';
            } else {
                _clearPluginFieldError('install-name');
            }
            if (!entrypoint) {
                _setPluginFieldError('install-entrypoint', 'Required.');
                firstInvalid = firstInvalid || 'install-entrypoint';
            } else if (!/:/.test(entrypoint)) {
                _setPluginFieldError('install-entrypoint', "Expected 'module.path:ClassName'.");
                firstInvalid = firstInvalid || 'install-entrypoint';
            } else {
                _clearPluginFieldError('install-entrypoint');
            }
            if (firstInvalid) {
                document.getElementById(firstInvalid)?.focus();
                return;
            }

            submitBtn.textContent = 'Installing...';
            submitBtn.disabled = true;
            try {
                const result = await api.installPlugin({
                    name,
                    hook,
                    entrypoint,
                    type: 'python',
                    timeout_ms: timeout,
                    fail_policy: failPolicy,
                    description,
                    enabled: true,
                });
                if (result.status === 'installed') {
                    installForm.classList.add('hidden');
                    document.getElementById('install-name').value = '';
                    document.getElementById('install-entrypoint').value = '';
                    document.getElementById('install-description').value = '';
                    await renderPluginList();
                    toast(`Plugin "${name}" installed successfully`, 'success');
                } else {
                    toast(`Install failed: ${result.detail || JSON.stringify(result)}`, 'error', 5000);
                }
            } catch (e) {
                toast(`Install error: ${e.message}`, 'error', 5000);
            }
            submitBtn.textContent = 'Install & Hot-Swap';
            submitBtn.disabled = false;
        });
    }
}

async function renderPluginList() {
    if (_tsMounted) return; // TS view owns the grid.
    const grid = document.getElementById('plugins-grid');
    if (!grid) return;

    try {
        const [data, stats] = await Promise.all([api.fetchPlugins(), api.fetchPluginStats().catch(() => ({}))]);
        const plugins = data.plugins || data || [];
        grid.innerHTML = '';

        plugins.forEach((p) => {
            const ring = (p.hook || 'unknown').toLowerCase();
            const color = RING_COLORS[ring] || 'slate';
            const ringClass = RING_STYLES[color] || RING_STYLES.slate;
            const enabled = p.enabled !== false;
            const s = stats[p.name] || {};
            const inv = s.invocations || 0;
            const errs = s.errors || 0;
            const blocks = s.blocks || 0;
            const avgLat = s.avg_latency_ms || 0;
            const hasStats = inv > 0;
            const errRate = inv > 0 ? ((errs / inv) * 100).toFixed(1) : '0.0';

            const pct = s.latency_percentiles || {};
            const hasPercentiles = pct.p50 > 0 || pct.p95 > 0 || pct.p99 > 0;

            const card = document.createElement('div');
            card.className = `bg-white/[0.03] backdrop-blur-xl rounded-2xl border border-white/[0.06] p-4 transition-all ${enabled ? '' : 'opacity-50'}`;
            // Plugin names, descriptions, versions and counts are passed through escapeHtml (quote-safe); the rest is
            // constants and numbers formatted locally.
            // slopless-disable-next-line VBC-070 -- see the comment above
            card.innerHTML = `
                <div class="flex items-start justify-between mb-2">
                    <div class="flex-1 min-w-0">
                        <h3 class="text-[11px] font-bold text-white truncate">${esc(p.name || 'Unknown')}</h3>
                        <div class="flex items-center gap-2 mt-1">
                            <span class="text-[10px] font-mono ${ringClass} px-1.5 py-0.5 rounded">${esc(ring.toUpperCase())}</span>
                            <span class="text-[10px] font-mono text-slate-600">${esc(p.timeout_ms || 500)}ms</span>
                            <span class="text-[10px] font-mono text-slate-600">${esc(p.fail_policy || 'open')}</span>
                        </div>
                    </div>
                    <div class="flex items-center gap-1.5 shrink-0">
                        ${p.version && p.version !== '0.0.0' ? `<span class="text-[10px] font-mono text-slate-500">v${esc(p.version)}</span>` : ''}
                        <div class="w-2 h-2 rounded-full ${enabled ? 'bg-emerald-400' : 'bg-slate-600'}"></div>
                    </div>
                </div>
                ${p.description ? `<p class="text-[9px] text-slate-500 mb-2 line-clamp-2">${esc(p.description)}</p>` : ''}
                <div class="grid grid-cols-4 gap-1 mt-2 pt-2 border-t border-white/[0.04]">
                    <div class="text-center">
                        <p class="text-[10px] font-bold font-mono ${hasStats ? 'text-white' : 'text-slate-600'}">${inv.toLocaleString()}</p>
                        <p class="text-[9px] text-slate-600 uppercase">calls</p>
                    </div>
                    <div class="text-center">
                        <p class="text-[10px] font-bold font-mono ${blocks > 0 ? 'text-rose-400' : 'text-slate-600'}">${esc(blocks)}</p>
                        <p class="text-[9px] text-slate-600 uppercase">blocks</p>
                    </div>
                    <div class="text-center">
                        <p class="text-[10px] font-bold font-mono ${errs > 0 ? 'text-amber-400' : 'text-slate-600'}">${errRate}%</p>
                        <p class="text-[9px] text-slate-600 uppercase">err</p>
                    </div>
                    <div class="text-center">
                        <p class="text-[10px] font-bold font-mono ${avgLat > 100 ? 'text-amber-400' : 'text-slate-600'}">${avgLat.toFixed(1)}</p>
                        <p class="text-[9px] text-slate-600 uppercase">ms avg</p>
                    </div>
                </div>
                ${
                    hasPercentiles
                        ? `
                    <div class="mt-2 pt-2 border-t border-white/[0.04]">
                        <div class="flex items-center justify-between">
                            <span class="text-[9px] text-slate-600 uppercase font-bold">Latency</span>
                            <div class="flex items-center gap-2">
                                <span class="text-[9px] font-mono text-slate-500">P50 <span class="text-white">${pct.p50.toFixed(1)}</span></span>
                                <span class="text-[9px] font-mono text-slate-500">P95 <span class="text-amber-400">${pct.p95.toFixed(1)}</span></span>
                                <span class="text-[9px] font-mono text-slate-500">P99 <span class="text-rose-400">${pct.p99.toFixed(1)}</span></span>
                            </div>
                        </div>
                    </div>
                `
                        : ''
                }
                ${renderConfigFields(p)}
                <div class="mt-2 pt-2 border-t border-white/[0.04] flex items-center justify-end gap-2">
                    <button type="button" data-drilldown="plugin:${esc(p.name)}" class="text-[10px] text-slate-500 hover:text-cyan-400 px-2 py-0.5 rounded hover:bg-white/5 transition-colors">Inspect</button>
                    <button type="button" data-action="toggle-plugin" data-name="${esc(p.name)}" class="text-[10px] text-slate-500 hover:text-amber-400 px-2 py-0.5 rounded hover:bg-white/5 transition-colors">${enabled ? 'Disable' : 'Enable'}</button>
                    <button type="button" data-action="uninstall-plugin" data-name="${esc(p.name)}" class="text-[10px] text-slate-500 hover:text-rose-400 px-2 py-0.5 rounded hover:bg-white/5 transition-colors">Uninstall</button>
                </div>
            `;
            grid.appendChild(card);
        });
        // Wire toggle/uninstall buttons
        grid.querySelectorAll('button[data-action]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const action = btn.dataset.action;
                const name = btn.dataset.name;
                if (action === 'toggle-plugin') {
                    const plugin = plugins.find((p) => p.name === name);
                    if (plugin) {
                        await api.togglePlugin(name, plugin.enabled === false);
                        await renderPluginList();
                        toast(`Plugin "${name}" ${plugin.enabled === false ? 'enabled' : 'disabled'}`, 'success');
                    }
                } else if (action === 'uninstall-plugin') {
                    const { confirm } = await import('../src/ui');
                    const ok = await confirm({
                        title: 'Uninstall plugin',
                        message: `Remove "${name}" from the pipeline? The proxy will hot-swap — in-flight requests finish through the old ring, new requests go through the new one.`,
                        confirmLabel: 'Uninstall',
                        danger: true,
                    });
                    if (!ok) return;
                    await api.uninstallPlugin(name);
                    await renderPluginList();
                    toast(`Plugin "${name}" uninstalled`, 'success');
                }
            });
        });
    } catch {
        grid.innerHTML = `
            <div class="col-span-2 flex flex-col items-center justify-center py-12 text-center">
                <div class="w-10 h-10 rounded-full bg-white/5 flex items-center justify-center mb-3">
                    <svg class="w-5 h-5 text-slate-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M12 9v2m0 4h.01M5.07 19h13.86c1.54 0 2.5-1.67 1.73-3L13.73 4c-.77-1.33-2.69-1.33-3.46 0L3.34 16c-.77 1.33.19 3 1.73 3z"/>
                    </svg>
                </div>
                <p class="text-[11px] font-bold text-slate-400 mb-1">Backend Offline</p>
                <p class="text-[9px] text-slate-600 font-mono">Start the gateway to load the plugin pipeline</p>
            </div>`;
    }
}

function renderConfigFields(plugin) {
    const schema = plugin.ui_schema;
    if (!schema || !Array.isArray(schema) || schema.length === 0) return '';

    const fields = schema
        .map(
            (f) => `
        <div class="flex items-center justify-between">
            <span class="text-[10px] text-slate-500">${esc(f.label || f.key)}</span>
            <span class="text-[10px] font-mono text-slate-400">${f.default !== undefined ? esc(f.default) : '--'}</span>
        </div>
    `
        )
        .join('');

    return `
        <div class="mt-2 pt-2 border-t border-white/[0.04] space-y-1">
            <p class="text-[9px] text-slate-600 uppercase font-bold mb-1">Config <span class="text-slate-700 normal-case">(read-only)</span></p>
            ${fields}
        </div>
    `;
}

function _setPluginFieldError(inputId, msg) {
    const input = document.getElementById(inputId);
    const err = document.getElementById(`${inputId}-err`);
    if (!input) return;
    input.setAttribute('aria-invalid', 'true');
    input.classList.add('border-rose-500/50');
    input.classList.remove('border-white/10');
    if (err) {
        err.textContent = msg;
        err.classList.remove('hidden');
    }
}

function _clearPluginFieldError(inputId) {
    const input = document.getElementById(inputId);
    const err = document.getElementById(`${inputId}-err`);
    if (!input) return;
    input.removeAttribute('aria-invalid');
    input.classList.remove('border-rose-500/50');
    input.classList.add('border-white/10');
    if (err) {
        err.classList.add('hidden');
        err.textContent = '';
    }
}
