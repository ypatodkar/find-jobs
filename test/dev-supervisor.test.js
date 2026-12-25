const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { start } = require('../scripts/dev');

test('a failed server terminates its sibling', () => {
  const calls = [];
  const launch = (exe, args) => {
    const child = new EventEmitter();
    child.exitCode = null;
    child.killed = 0;
    child.kill = () => child.killed++;
    calls.push({ exe, args, child });
    return child;
  };
  const signals = new EventEmitter();
  const running = start([['api.js'], ['vite.js']], launch, signals);
  calls[0].child.exitCode = 1;
  calls[0].child.emit('exit', 1);
  assert.equal(calls[1].child.killed, 1);
  assert.equal(process.exitCode, 1);
  process.exitCode = 0;
  signals.emit('SIGINT');
  assert.equal(calls[1].child.killed, 1);
  assert.equal(running.children.length, 2);
});

test('Ctrl-C terminates both servers', () => {
  const signals = new EventEmitter();
  const children = [];
  start([['api.js'], ['vite.js']], () => {
    const child = Object.assign(new EventEmitter(), { exitCode: null, killed: 0, kill() { this.killed++; } });
    children.push(child);
    return child;
  }, signals);
  signals.emit('SIGINT');
  assert.deepEqual(children.map(child => child.killed), [1, 1]);
});
