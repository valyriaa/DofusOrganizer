'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { neighbors, encodePath, planPath } = require('../game-skills/cell-path-planner');

test('recorded movement steps and request encoding agree with the grid', () => {
    const cells = [370, 384, 399, 400, 414, 429, 457];
    const directions = [1, 1, 0, 1, 1, 2];
    for (let index = 0; index < directions.length; index++) {
        assert.deepEqual(neighbors(cells[index]).find(item => item.cell === cells[index + 1]),
            { cell: cells[index + 1], direction: directions[index] });
    }
    assert.deepEqual(encodePath(cells, directions), [4466, 399, 4496, 8621, 8649]);
});

test('all grid edges have an inverse without wrapping around row boundaries', () => {
    for (let cell = 0; cell < 560; cell++) {
        for (const neighbor of neighbors(cell)) {
            assert.ok(neighbors(neighbor.cell).some(back => back.cell === cell &&
                back.direction === (neighbor.direction + 4) % 8));
        }
    }
    assert.ok(!neighbors(13).some(item => item.cell === 14 && item.direction === 0));
    assert.ok(!neighbors(14).some(item => item.cell === 13 && item.direction === 4));
});

test('a confirmed upward transition uses the recorded path and waypoints', () => {
    const cells = [489, 488, 487, 486, 471, 443, 415, 387, 359, 331,
                   303, 275, 247, 219, 191, 163, 135, 107, 79, 51, 23];
    const directions = [4, 4, 4, 5, ...Array(16).fill(6)];
    for (let index = 0; index < directions.length; index++) {
        assert.deepEqual(neighbors(cells[index]).find(item => item.cell === cells[index + 1]),
            { cell: cells[index + 1], direction: directions[index] });
    }
    assert.deepEqual(encodePath(cells, directions), [16873, 20966, 25047, 24599]);
});

test('random target samples any reachable cell and does not mean random top-row cell', () => {
    const mapData = { cellsData: Array.from({ length: 560 }, (_, cellNumber) => ({ cellNumber, mov: 1, mapChangeData: 0 })) };
    const result = planPath({ mapId: 1, start: 280, randomReachable: true, mapData, blocked: [], random: () => 0 });
    assert.equal(result.status, 'candidate');
    assert.equal(result.target, 'random');
    assert.equal(result.destination, 281);
    assert.notEqual(result.destination, 280);
    const top = planPath({ mapId: 1, start: 280, top: true, mapData, blocked: [], random: () => 0 });
    assert.equal(top.target, 'top');
    assert.ok(top.destination < 14);
});
