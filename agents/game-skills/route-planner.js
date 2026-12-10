'use strict';

const fs = require('node:fs');

class MinHeap {
    constructor() { this.items = []; }
    push(item) {
        const a = this.items;
        a.push(item);
        let i = a.length - 1;
        while (i > 0) {
            const parent = Math.floor((i - 1) / 2);
            if (a[parent].cost <= item.cost) break;
            a[i] = a[parent];
            i = parent;
        }
        a[i] = item;
    }
    pop() {
        const a = this.items;
        const first = a[0];
        const last = a.pop();
        if (a.length) {
            let i = 0;
            while (true) {
                let child = i * 2 + 1;
                if (child >= a.length) break;
                if (child + 1 < a.length && a[child + 1].cost < a[child].cost) child++;
                if (a[child].cost >= last.cost) break;
                a[i] = a[child];
                i = child;
            }
            a[i] = last;
        }
        return first;
    }
    get length() { return this.items.length; }
}

function planRoute(input) {
    if (!input || typeof input !== 'object' || typeof input.start !== 'string' || !input.start || typeof input.goal !== 'string' || !input.goal || !Array.isArray(input.edges)) {
        throw new Error('start, goal and an edges array are required.');
    }
    const inventory = input.inventory ?? {};
    const facts = input.facts ?? {};
    if (!inventory || typeof inventory !== 'object' || Array.isArray(inventory) || !facts || typeof facts !== 'object' || Array.isArray(facts)) throw new Error('inventory and facts must be objects.');
    for (const value of Object.values(inventory)) if (value !== null && (!Number.isSafeInteger(value) || value < 0)) throw new Error('Inventory quantities must be non-negative integers or null.');
    for (const value of Object.values(facts)) if (value !== null && typeof value !== 'boolean') throw new Error('Facts must be boolean or null.');
    const maxStates = input.max_states ?? 10000;
    if (!Number.isSafeInteger(maxStates) || maxStates < 1 || maxStates > 100000) throw new Error('max_states must be an integer between 1 and 100000.');

    const resources = new Set();
    const adjacency = new Map();
    const ids = new Set();
    for (const edge of input.edges) {
        if (!edge || typeof edge.id !== 'string' || !edge.id || typeof edge.from !== 'string' || !edge.from || typeof edge.to !== 'string' || !edge.to || ids.has(edge.id)) throw new Error('Each edge needs a unique id, from and to.');
        ids.add(edge.id);
        if (edge.cost != null && (typeof edge.cost !== 'number' || !Number.isFinite(edge.cost) || edge.cost < 0)) throw new Error(`Invalid cost for edge '${edge.id}'.`);
        if (edge.consume != null && (typeof edge.consume !== 'object' || Array.isArray(edge.consume))) throw new Error(`Invalid consumption for edge '${edge.id}'.`);
        for (const [name, count] of Object.entries(edge.consume || {})) {
            if (!name || !Number.isSafeInteger(count) || count < 1) throw new Error(`Invalid consumption for edge '${edge.id}'.`);
            resources.add(name);
        }
        if (edge.requires != null && (!Array.isArray(edge.requires) || edge.requires.some(name => typeof name !== 'string' || !name))) throw new Error(`Invalid requirements for edge '${edge.id}'.`);
        if (!adjacency.has(edge.from)) adjacency.set(edge.from, []);
        adjacency.get(edge.from).push(edge);
    }
    const names = [...resources].sort();
    const initial = names.map(name => Object.prototype.hasOwnProperty.call(inventory, name) ? inventory[name] : null);
    const key = (node, counts) => JSON.stringify([node, ...counts]);
    const firstKey = key(input.start, initial);
    const records = new Map([[firstKey, { node: input.start, counts: initial, cost: 0, previous: null, edge: null }]]);
    const queue = new MinHeap();
    queue.push({ key: firstKey, cost: 0 });
    const skipped = { unknown_cost: 0, unknown_requirement: 0, unknown_inventory: 0 };
    let visited = 0;
    while (queue.length) {
        const current = queue.pop();
        const state = records.get(current.key);
        if (current.cost !== state.cost) continue;
        if (visited >= maxStates) return { status: 'limit_reached', route: null, visited, skipped, optimality: 'undetermined' };
        visited++;
        if (state.node === input.goal) {
            const route = [];
            let cursor = state;
            while (cursor.previous !== null) {
                route.push(cursor.edge);
                cursor = records.get(cursor.previous);
            }
            route.reverse();
            return { status: 'found', objective: input.objective ?? null, cost: state.cost, route, remaining_inventory: Object.fromEntries(names.map((name, i) => [name, state.counts[i]])), visited, skipped, optimality: 'shortest_among_provided_feasible_known_edges' };
        }
        for (const edge of adjacency.get(state.node) || []) {
            if (edge.cost == null) { skipped.unknown_cost++; continue; }
            let blocked = false;
            for (const requirement of edge.requires || []) {
                if (facts[requirement] !== true) {
                    if (!Object.prototype.hasOwnProperty.call(facts, requirement) || facts[requirement] === null) skipped.unknown_requirement++;
                    blocked = true;
                }
            }
            if (blocked) continue;
            const counts = state.counts.slice();
            for (const [name, amount] of Object.entries(edge.consume || {})) {
                const i = names.indexOf(name);
                if (counts[i] === null) { skipped.unknown_inventory++; blocked = true; }
                else if (counts[i] < amount) blocked = true;
                else counts[i] -= amount;
            }
            if (blocked) continue;
            const nextCost = state.cost + edge.cost;
            if (!Number.isFinite(nextCost)) throw new Error('Total route cost exceeds the supported range.');
            const nextKey = key(edge.to, counts);
            if (!records.has(nextKey) || nextCost < records.get(nextKey).cost) {
                records.set(nextKey, { node: edge.to, counts, cost: nextCost, previous: current.key, edge: { id: edge.id, from: edge.from, to: edge.to, type: edge.type || null, cost: edge.cost, consume: edge.consume || {}, requires: edge.requires || [] } });
                queue.push({ key: nextKey, cost: nextCost });
            }
        }
    }
    return { status: 'no_known_route', route: null, visited, skipped, optimality: 'undetermined' };
}

if (require.main === module) {
    if (process.argv.length !== 3) {
        console.error('Usage: node game-skills/route-planner.js <route-input.json>');
        process.exitCode = 2;
    } else {
        try { console.log(JSON.stringify(planRoute(JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))), null, 2)); }
        catch (error) { console.error(error.message); process.exitCode = 1; }
    }
}

module.exports = { planRoute };
