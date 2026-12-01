// Testes do cálculo de IRT, INSS e folha. Correr: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

// Extrai o "core" (sem DOM) do index.html: do início do 1.º <script> até ao fecho da factory.
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8').split(/\r?\n/);
const start = html.findIndex(l => l.startsWith('(function (root, factory)'));
const ret = html.findIndex((l, i) => i > start && l.trim() === 'return Core;');
const src = html.slice(start, ret + 2).join('\n'); // inclui "});"
const mod = { exports: {} };
new Function('module', src + '\n')(mod);
const Core = mod.exports;

const T = Core.irtTable2026();
const irt = (b) => Core.irt(b, T);
const D = () => ({ params: { inssEmployee: 3, inssEmployer: 8, hr: {}, irtTables: Core.defaultIrtTables() } });

test('tabela tem 11 escalões e termina em aberto', () => {
  assert.equal(T.length, 11);
  assert.equal(T[10].upTo, null);
});

test('isento até 150.000 Kz (inclusive)', () => {
  assert.equal(irt(0), 0);
  assert.equal(irt(100000), 0);
  assert.equal(irt(150000), 0);
});

// [matéria colectável, IRT esperado] = parcela fixa + (MC - limite inferior) x taxa.
// Valores calculados à mão a partir da tabela do código (Anexo I, Lei 14/25); conferir a tabela no diploma.
const cases = [
  [150001, 12500.16],
  [200000, 12500 + 50000 * 0.16],
  [250000, 31250 + 50000 * 0.18],
  [300000, 31250 + 100000 * 0.18],
  [400000, 49250 + 100000 * 0.19],
  [500000, 49250 + 200000 * 0.19],
  [750000, 87250 + 250000 * 0.20],
  [1000000, 87250 + 500000 * 0.20],
  [1250000, 187250 + 250000 * 0.21],
  [1750000, 292250 + 250000 * 0.22],
  [2250000, 402250 + 250000 * 0.23],
  [4000000, 517250 + 1500000 * 0.24],
  [7500000, 1117250 + 2500000 * 0.245],
  [12000000, 2342250 + 2000000 * 0.25],
];
for (const [mc, esperado] of cases) {
  test(`IRT de ${mc} Kz = ${esperado}`, () => assert.equal(irt(mc), Core.round2(esperado)));
}

test('IRT nunca decresce quando a matéria colectável aumenta', () => {
  let prev = 0;
  for (let b = 0; b <= 12000000; b += 5000) {
    const v = irt(b);
    assert.ok(v >= prev, `desce em ${b}: ${v} < ${prev}`);
    prev = v;
  }
});

test('Fronteiras entre escalões: salto máximo documentado', () => {
  // A tabela tem degraus; este teste regista-os para que uma alteração seja notada.
  const jumps = T.slice(0, -1).map(b => Core.round2(irt(b.upTo + 1) - irt(b.upTo)));
  console.log('Saltos de IRT em cada fronteira:', jumps.join(', '));
  jumps.forEach(j => assert.ok(j >= 0));
});

test('INSS: alimentação e transporte até 30.000 Kz não entram na base', () => {
  const r = Core.calcSpec(D(), { base: 300000, allowances: { meal: 30000, transport: 30000 } }, '2026-06', { factor: 1 });
  assert.equal(r.inssBase, 300000);
  assert.equal(r.inssEmp, 9000);
  assert.equal(r.inssEr, 24000);
});

test('INSS: só o excedente acima do limite incide', () => {
  const r = Core.calcSpec(D(), { base: 300000, allowances: { meal: 50000 } }, '2026-06', { factor: 1 });
  assert.equal(r.inssBase, 320000);
  assert.equal(r.exAllow, 30000);
});

test('INSS: outras rubricas (renda de casa) incidem na totalidade', () => {
  const r = Core.calcSpec(D(), { base: 300000, allowances: { housing: 40000 } }, '2026-06', { factor: 1 });
  assert.equal(r.inssBase, 340000);
});

test('Exemplo do PDF: base 300.000 + alimentação 30.000 + transporte 30.000', () => {
  const r = Core.calcSpec(D(), { base: 300000, allowances: { meal: 30000, transport: 30000 } }, '2026-06', { factor: 1 });
  assert.equal(r.gross, 360000);
  assert.equal(r.inssEmp, 9000);
  assert.equal(r.irtBase, 300000 - 9000);             // bruto - isenções(60k) - INSS
  assert.equal(r.irt, irt(291000));
  assert.equal(r.net, Core.round2(360000 - 9000 - r.irt));
  assert.equal(r.cost, 360000 + 24000);                // custo directo = bruto + INSS patronal
});

test('Horas extra: 30 h a +50% e acima a +75%', () => {
  const d = D(), h = 300000 * 12 / (52 * 44);
  const r = Core.calcSpec(d, { base: 300000 }, '2026-06', { ot: 40 });
  assert.equal(r.overtime, Core.round2(h * (30 * 1.5 + 10 * 1.75)));
});

test('Salário abaixo do mínimo gera aviso', () => {
  const r = Core.calcSpec(D(), { base: 80000 }, '2026-06', {});
  assert.ok(r.warnings.some(w => /mínimo/.test(w)));
});

test('Tabelas versionadas: usa a vigente no mês', () => {
  const d = D();
  d.params.irtTables.push({ id: 'x', label: 'Hipotética 2027', from: '2027-01-01', exempt: 0, table: [{ upTo: null, rate: 10, fixed: 0, excessOf: 0 }] });
  assert.equal(Core.irtTableFor(d, '2026-12').label, 'Lei n.º 14/25 (OGE 2026), Grupo A');
  assert.equal(Core.irtTableFor(d, '2027-01').label, 'Hipotética 2027');
});

test('Folha de ponto: uma linha por dia, estados e totais', () => {
  const d = D();
  d.employees = [{ id: 'e1', name: 'Teste', admission: '2026-01-01' }];
  d.attendance = [{ id: 'a1', empId: 'e1', date: '2026-06-02', in: '08:00', out: '18:00', worked: 9, late: 0, ot: 1, ot75: 0, kind: 'util' }];
  d.leaves = [{ empId: 'e1', type: 'doenca', start: '2026-06-03', end: '2026-06-03' }];
  d.vacations = [{ empId: 'e1', status: 'aprovada', start: '2026-06-04', end: '2026-06-04' }];
  const ts = Core.timesheet(d, 'e1', '2026-06');
  assert.equal(ts.rows.length, 30);
  assert.equal(ts.totals.days, 1);
  assert.equal(ts.totals.worked, 9);
  assert.equal(ts.totals.ot, 1);
  const by = (iso) => ts.rows.find(r => r.date === iso);
  assert.equal(by('2026-06-03').note, 'Doença');
  assert.equal(by('2026-06-04').note, 'Férias');
  assert.equal(by('2026-06-06').note, 'Descanso');
  assert.equal(by('2026-06-05').note, 'Sem registo');
});
