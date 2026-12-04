/**
 * Server-provided names must reach the DOM as text, never as markup.
 *
 * The payload is the classic one: if any of these sites interpolates the value
 * into an innerHTML template unescaped, the <img> below becomes a real element
 * (and its onerror handler an attribute) instead of staying inside a text node.
 * Each test asserts on the DOM that was built, not on a string, so a regression
 * in any escaping layer shows up as an element that should not exist.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { api } = vi.hoisted(() => ({
    api: {
        fetchGuardsStatus: vi.fn(),
        fetchSpend: vi.fn(),
        fetchCostEfficiency: vi.fn(),
    },
}));
vi.mock('../services/api.js', () => ({ api }));

import { initAnalytics } from '../components/analytics.js';
import { store } from '../services/store.js';
import { drilldown } from '../src/services/drilldown';
import { explain } from '../src/services/explain';
import { escapeHtml } from '../src/ui/escape';
import { mountHealthPanel } from '../src/views/settings/HealthPanel';

const PAYLOAD = '<img src=x onerror=alert(1)>';
// Breaks out of a double-quoted attribute, then adds an event handler.
const ATTR_PAYLOAD = '" onmouseover="alert(1)" x="';

/** True when the payload turned into DOM instead of staying text. */
function injected(root: Element | Document): boolean {
    return root.querySelector('img') !== null || root.querySelector('[onerror],[onmouseover]') !== null;
}

const flush = async (): Promise<void> => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
};

beforeEach(() => {
    document.body.innerHTML = '';
    vi.clearAllMocks();
});

afterEach(async () => {
    vi.unstubAllGlobals();
    // The drawer is a singleton that keeps reusing its open panel, so close it
    // (the DOM removal is deferred 200ms) before the next test opens its own.
    document.querySelector<HTMLElement>('[data-testid="drawer-close"]')?.click();
    await new Promise((r) => setTimeout(r, 250));
    document.body.innerHTML = '';
});

describe('escapeHtml', () => {
    it('renders a tag payload as text', () => {
        const host = document.createElement('div');
        host.innerHTML = `<span>${escapeHtml(PAYLOAD)}</span>`;
        expect(injected(host)).toBe(false);
        expect(host.textContent).toBe(PAYLOAD);
    });

    it('keeps an attribute payload inside the attribute', () => {
        const host = document.createElement('div');
        host.innerHTML = `<button data-id="${escapeHtml(ATTR_PAYLOAD)}">x</button>`;
        const btn = host.querySelector('button')!;
        expect(btn.hasAttribute('onmouseover')).toBe(false);
        expect(btn.getAttribute('data-id')).toBe(ATTR_PAYLOAD);
    });
});

describe('HealthPanel (TS view)', () => {
    it('renders the worst upstream id and circuit state as text', async () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const handle = mountHealthPanel(host, {
            fetchHealth: vi.fn().mockResolvedValue({ status: 'ok', components: {} }),
            fetchSlos: vi.fn().mockResolvedValue({
                budget: { limit: 10, spent: 1, burn_percentage: 10, saturated: false },
                upstream_error_rates: {
                    [PAYLOAD]: { success_count: 1, failure_count: 3, error_rate: 0.75, circuit_state: PAYLOAD },
                },
            }),
        });
        await handle.refresh();

        const tile = host.querySelector('[data-testid="health-slos"]');
        expect(tile).not.toBeNull();
        expect(injected(host)).toBe(false);
        expect(tile!.textContent).toContain(PAYLOAD);
    });
});

describe('explain drawer (TS service)', () => {
    it('renders provider source names as text', async () => {
        Object.assign(store.state, { registry: [{ id: 'ep1', url: 'http://x', _source: PAYLOAD }] });
        await explain.open('provider-count', null);
        await flush();

        expect(injected(document.body)).toBe(false);
        expect(document.body.textContent).toContain(PAYLOAD);
    });

    it('renders the circuit state and endpoint id as text', async () => {
        api.fetchGuardsStatus.mockResolvedValue({ circuit_breakers: { [PAYLOAD]: { state: PAYLOAD } } });
        await explain.open('circuit', PAYLOAD);
        await flush();

        expect(injected(document.body)).toBe(false);
        expect(document.body.textContent).toContain(PAYLOAD);
    });
});

describe('drilldown drawer (TS service)', () => {
    it('renders endpoint and audit-row fields as text on every tab', async () => {
        Object.assign(store.state, {
            registry: [
                { id: PAYLOAD, url: PAYLOAD, status: PAYLOAD, type: 'openai' },
                { id: ATTR_PAYLOAD, url: PAYLOAD, status: PAYLOAD, type: 'openai' },
            ],
        });
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: true,
                json: async () => ({
                    items: [
                        {
                            req_id: ATTR_PAYLOAD,
                            ts: PAYLOAD,
                            provider: 'openai',
                            model: PAYLOAD,
                            status: PAYLOAD,
                            latency_ms: 12,
                        },
                    ],
                }),
            })
        );
        await drilldown.open('endpoint', PAYLOAD);
        await flush();

        for (const tab of ['overview', 'timeline', 'config', 'related']) {
            const btn = [...document.querySelectorAll('button')].find((b) => b.textContent === tab);
            expect(btn, `tab ${tab}`).toBeDefined();
            btn!.click();
            expect(injected(document.body), `tab ${tab}`).toBe(false);
        }
        // The related tab lists the sibling endpoint whose id breaks out of an attribute.
        const related = document.querySelector('[data-drilldown^="endpoint:"]');
        expect(related).not.toBeNull();
        expect(related!.hasAttribute('onmouseover')).toBe(false);
        expect(related!.getAttribute('data-drilldown')).toBe(`endpoint:${ATTR_PAYLOAD}`);
    });
});

describe('analytics (legacy JS component)', () => {
    it('renders model and provider names from the spend breakdown as text', async () => {
        for (const id of ['analytics-by-model', 'analytics-by-provider', 'analytics-efficiency']) {
            const el = document.createElement('div');
            el.id = id;
            document.body.appendChild(el);
        }
        api.fetchSpend.mockImplementation(async (groupBy: string) => ({
            total: {},
            breakdown: [{ [groupBy]: PAYLOAD, requests: 1, total_cost_usd: 0.5, avg_latency_ms: 10 }],
        }));
        api.fetchCostEfficiency.mockResolvedValue({
            cheapest_model: PAYLOAD,
            most_expensive_model: PAYLOAD,
            models: [{ model: PAYLOAD, requests: 1 }],
        });
        initAnalytics();
        await flush();

        expect(document.getElementById('analytics-by-model')!.textContent).toContain(PAYLOAD);
        expect(document.getElementById('analytics-efficiency')!.textContent).toContain(PAYLOAD);
        expect(injected(document.body)).toBe(false);
    });
});
