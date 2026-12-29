/**
 * Glossary terms sourced from scientific-data.ts / literature refs.
 */

import { SEG_DATA, PHYSICAL_CONSTANTS } from '../scientific-data';
import { SEG_SPEC } from '../seg-operator-state';
import { SEG_LAYERS } from '../../generated/seg-layers';
import { DROP_TUBE, HOMOPOLAR, MAGLEV, MHD, PELTIER, PULSE_COIL_CORE } from '../../generated/physics-constants';
import { dropTubeDragCoeff, dropTubeTerminalVelocity } from '../devices/quanta/drop-tube';

export interface GlossaryEntry {
  title: string;
  body: string;
  unit?: string;
  value?: string;
  source?: string;
}

export const SEG_GLOSSARY: Record<string, GlossaryEntry> = {
  NdFeB: {
    title: 'NdFeB N52',
    body: 'Neodymium-iron-boron, the permanent-magnet alloy. Here it is only the magnet layer, third from the inside; the sources say "magnet" without naming the alloy, so N52 is assumed. Its remanence sets the field of the rollers in the model.',
    unit: 'T',
    value: `${SEG_DATA.MAGNET.Br} T Br`,
    source: 'Arnold N52 data sheet (1.42–1.48 T); alloy assumed'
  },
  'neodymium-metal': {
    title: 'Neodymium (metal)',
    body: 'The element, the innermost layer of a roller and stator ring. At room temperature it is paramagnetic, not a permanent magnet: it orders only below about 20 K. Not to be confused with NdFeB, the magnet alloy that contains it.',
    unit: 'kg/m³',
    value: `${SEG_LAYERS[0].densityKgM3} kg/m³`,
    source: 'US 9,871,431 B2, claim 12 (layer order)'
  },
  'B-field': {
    title: 'Magnetic flux density (B)',
    body: 'Axial B-field from cylindrical NdFeB rollers. Surface reference used for telemetry gauges.',
    unit: 'T',
    value: `${SEG_SPEC.B_SURFACE_T} T (ref)`,
    source: 'Wolfram-validated SEG_DATA'
  },
  'energy-density': {
    title: 'Magnetic energy density',
    body: 'u = B² / (2μ₀). Scales particle glow and flux-line intensity in the visualizer.',
    unit: 'J/m³',
    value: `${(SEG_SPEC.ENERGY_DENSITY_SURFACE_JM3 / 1e6).toFixed(2)} MJ/m³`,
    source: 'SEG_DATA.ENERGY_DENSITY'
  },
  stator: {
    title: 'Stator rings',
    body: 'Three concentric rings; the rollers run around the outer edge of each. Four layers, inside to outside: neodymium, dielectric, magnet, copper. Roschin and Godin describe another order for the same design (neodymium, nylon, iron, titanium outermost), so the sources disagree on the outer layer. No source gives a thickness: the widths drawn are assumed.',
    value: '4 layers',
    source: 'US 9,871,431 B2, claim 12; Roschin & Godin'
  },
  'pickup-coil': {
    title: 'Pickup coils (C-core)',
    body: 'Outer ring of induction coils. EMF rises when magnetic rollers pass nearest the coil leg.',
    source: 'Operator panel telemetry'
  },
  flux: {
    title: 'RK4 flux lines',
    body: 'Magnetic field lines traced around the rings and rollers (WebGPU path). In focus they come from the magnet layers of both, magnetised vertically; the overview and the low quality tiers draw a quick version from the rollers alone.',
    source: 'physics/field-builders.ts (segMagnets); passes/flux-line-tracer.wgsl'
  },
  ionization: {
    title: 'Ionization / corona torus',
    body: 'High-ω regime: air breakdown proxy around outer orbit. Shown as particle corona and green underglow.',
    source: 'Simulation (segOmega > 0.6)'
  },
  'air-gap': {
    title: 'Roller air gap',
    body: 'Clearance between a roller and the outer edge of the stator ring it runs on, and between neighbouring rollers. The Searl layout assumes 3 mm and derives every ring and roller size from it; those sizes are not measurements of a prototype. The Roschin–Godin paper gives 1 mm.',
    unit: 'mm',
    value: '3 mm (assumed)',
    source: 'seg-layout.ts; Roschin & Godin (1 mm)'
  },
  'seg-claims': {
    title: 'Unverified SEG claims',
    body: 'Self-running, output above input, cooling of the surroundings and loss of weight are reported by the inventors and by Roschin and Godin. None has been independently verified, and none is simulated here: the drive you set is what turns the rollers.',
    value: 'not simulated',
    source: 'Claims, not data'
  },
  mu0: {
    title: 'Vacuum permeability μ₀',
    body: 'Fundamental constant linking B-field to magnetic energy density.',
    unit: 'H/m',
    value: String(PHYSICAL_CONSTANTS.MU_0),
    source: 'CODATA / PHYSICAL_CONSTANTS'
  },
  'belt-charge': {
    title: 'Belt charge transfer',
    body: 'An insulating belt physically carries charge from a grounded comb to an upper comb near the sphere — dQ/dt scales with belt speed. Classroom Van de Graaff model, not a metrology instrument.',
    source: 'devices/quanta/van-de-graaff.ts'
  },
  'sphere-capacitance': {
    title: 'Isolated-sphere capacitance',
    body: 'C = 4πε₀r for a sphere far from other conductors. Voltage V = Q/C rises until leakage and corona losses balance the belt current.',
    unit: 'F',
    source: 'Electrostatics — isolated conductor capacitance'
  },
  corona: {
    title: 'Corona / spark discharge',
    body: 'When the sphere field exceeds the classroom air-breakdown estimate (~3×10⁶ V/m × gap), a spark discharges a fraction of the stored charge.',
    source: 'devices/quanta/van-de-graaff.ts spark-gap model'
  },
  'hall-voltage': {
    title: 'Hall voltage (V_H)',
    body: 'Transverse voltage induced across a current-carrying strip in a perpendicular magnetic field: V_H = I·B / (n·e·t).',
    unit: 'V',
    source: 'Hall 1879 / devices/quanta/hall-effect.ts'
  },
  'hall-coefficient': {
    title: 'Hall coefficient (R_H)',
    body: 'R_H = 1 / (n·e) — depends only on the carrier density of the sample, not its geometry or drive current.',
    unit: 'm³/C',
    source: 'devices/quanta/hall-effect.ts'
  },
  'carrier-density': {
    title: 'Charge carrier density (n)',
    body: 'Semiconductors have carrier densities ~1e21 m⁻³ (large Hall voltage); metals ~1e28 m⁻³ (Hall voltage nearly vanishes at the same current and field).',
    unit: 'm⁻³',
    source: 'devices/quanta/hall-effect.ts HALL_CARRIER_PROFILES'
  },
  'lorentz-force': {
    title: 'Lorentz force on a current (F = I ℓ × B)',
    body: 'A straight conductor of length ℓ carrying current I across a uniform transverse field B feels a force F = I·ℓ·B along the rails. Classroom rail-motor force only — not a launcher or weapons model.',
    unit: 'N',
    source: 'Griffiths ch. 5 / devices/quanta/lorentz-sled.ts'
  },
  'armature-current': {
    title: 'Armature current (I)',
    body: 'Current in the series R–L drive loop closed through the sliding armature. It rises toward (V − B·ℓ·v)/R, so it falls as the sled speeds up.',
    unit: 'A',
    source: 'devices/quanta/lorentz-sled.ts'
  },
  'back-emf': {
    title: 'Back-EMF (B·ℓ·v)',
    body: 'The moving armature is itself a rod sweeping through B, so it generates a voltage that opposes the supply. Terminal speed is where back-EMF plus friction balance the drive.',
    unit: 'V',
    source: 'devices/quanta/lorentz-sled.ts'
  },
  'bench-field': {
    title: 'Bench field (B)',
    body: 'The transverse field across the rail gap. By default it is the local B slider on this device; with lab field coupling on it follows the MHD channel\u2019s simulated estimate instead, clamped to this bench\u2019s range.',
    unit: 'T',
    source: 'devices/quanta/lorentz-sled.ts LORENTZ.fieldTDefault'
  },
  'field-coupling': {
    title: 'Lab field coupling',
    body: 'Optional bus that feeds one device\u2019s simulated B estimate into another\u2019s plant (Halbach \u2192 Hall, MHD \u2192 rail sled), clamped to the destination\u2019s catalog range. Off by default. It propagates a simulated estimate \u2014 it is not a Maxwell solve and not metrology.',
    unit: 'T',
    source: 'renderers/shared/field-network.ts (ADR-0011)'
  },
  'primary-current': {
    title: 'Primary current (I_p)',
    body: 'Current in the driven winding. It magnetises the core; the secondary sees only the flux that current produces, never the current itself.',
    unit: 'A',
    source: 'devices/quanta/transformer.ts'
  },
  'mutual-inductance': {
    title: 'Mutual inductance (M)',
    body: 'M = k\u00b7\u221a(L_p\u00b7L_s) \u2014 how much EMF a change of current in one winding induces in the other. Only a changing flux couples: hold the primary current constant and the secondary goes dead.',
    unit: 'H',
    source: 'devices/quanta/transformer.ts'
  },
  'turns-ratio': {
    title: 'Turns ratio (N_s / N_p)',
    body: 'Sets V_s / V_p in the ideal limit. More secondary turns buys voltage and costs current; power out never exceeds power in.',
    source: 'devices/quanta/transformer.ts'
  },
  'coupling-coefficient': {
    title: 'Coupling coefficient (k)',
    body: 'The fraction of primary flux that reaches the secondary, 0\u20131. The Leakage toggle drops k, so V_s falls while I_p does not \u2014 the missing flux closes through air. Here k is a dial, not a number computed from the core geometry.',
    source: 'devices/quanta/transformer.ts leakage toggle'
  },
  'induction-charging': {
    title: 'Charging by induction',
    body: 'Each ring is wired to the opposite bucket, so a ring at one polarity pushes the opposite charge onto every drop that falls through it \u2014 without contact and without rubbing.',
    source: 'Kelvin 1867 water-dropping influence machine'
  },
  'kelvin-ceiling': {
    title: 'Voltage ceiling (Kelvin dropper)',
    body: 'Each bucket is a small capacitor (\u2248 40 pF), so V = Q/C climbs as charged drops land. Two things fight the climb: leakage bleeding charge away, and the bucket\u2019s own rising field doing work against every incoming drop. The plant carries both as the leak term and the drive term in dV/dt.',
    unit: 'V',
    source: 'cpp/src/plant/kelvin_plant.cpp / constants.json kelvin.bucketCapacitanceF'
  },
  'kelvin-breakdown': {
    title: 'Bucket-gap breakdown',
    body: 'At V_break the gap between the oppositely charged buckets ionises and the plant fires a spark, dumping ~98% of the stored charge so the loop restarts from near zero \u2014 the sawtooth in the readout. V_break is the classroom air-breakdown estimate (3\u00d710\u2076 V/m) across the bench gap, not a measured flashover.',
    unit: 'V',
    value: '\u2248 60 kV',
    source: 'cpp/src/plant/kelvin_plant.h vBreak / constants.json kelvin.eBreakdownVm'
  },
  'positive-feedback': {
    title: 'Positive feedback',
    body: 'More charge in a bucket strengthens the opposite ring, which charges the next drop harder. dV/dt carries a term proportional to V, so the voltage climbs roughly exponentially until leakage or breakdown caps it.',
    source: 'cpp/src/plant/kelvin_plant.cpp'
  },
  'heron-head': {
    title: 'Driving head h',
    body: 'The one hydraulic state the Heron bench keeps. The drive tops it up and the jet drains it in proportion to exit speed. Gauge pressure is hydrostatic, p = \u03c1 g h \u2014 not an air pressure inside a sealed vessel.',
    unit: 'm',
    value: 'p = \u03c1 g h',
    source: 'renderers/shared/device-physics.ts, heron-layout.ts'
  },
  'bernoulli-exit': {
    title: 'Bernoulli exit speed',
    body: 'Ideal jet speed from a head h is \u221a(2 g h). The model shares the head between the nozzle, through its discharge coefficient C_d, and friction in the supply pipe, so the exit speed never exceeds the ideal figure. A jet leaving at v rises v\u00b2/2g.',
    unit: 'm/s',
    value: 'h = v\u00b2/2g \u00b7 (1/C_d\u00b2 + f (L/D)(A_n/A_p)\u00b2)',
    source: 'heron-layout.ts computeHeronHydraulics'
  },
  'swamee-jain': {
    title: 'Swamee\u2013Jain friction',
    body: 'An explicit fit for the Darcy friction factor at a given Reynolds number and relative roughness. Head loss is h_loss = f (L/D) v_pipe\u00b2/2g at the speed in the pipe, which is the nozzle speed times the area ratio A_n/A_p, so longer or thinner pipe costs more head.',
    value: 'h_loss = f (L/D) v_pipe\u00b2/2g',
    source: 'heron-layout.ts swameeJainFriction'
  },
  'capacitor-discharge': {
    title: 'Capacitor-bank charge and fire',
    body: `The bank relaxes toward drive \u00d7 ${PULSE_COIL_CORE.vChargeMax} V with a ${PULSE_COIL_CORE.chargeTauS} s time constant and fires at ${Math.round(PULSE_COIL_CORE.fireFraction * 100)}% of that target.`,
    unit: 'V',
    value: `V_max = ${PULSE_COIL_CORE.vChargeMax} V`,
    source: 'physics/constants.json pulseCoil'
  },
  'rl-time-constant': {
    title: 'L/R time constant',
    body: 'In a series R\u2013L circuit the current cannot jump: L dI/dt = V \u2212 R I. The time constant L/R sets how fast it approaches V/R, and the starting slope is V/L.',
    unit: 's',
    value: `L/R = ${((PULSE_COIL_CORE.lHenry / PULSE_COIL_CORE.rOhm) * 1000).toFixed(1)} ms`,
    source: 'physics/constants.json pulseCoil'
  },
  'ring-down': {
    title: 'Underdamped ring-down',
    body: 'With the capacitor in the loop the circuit is a damped LC: it oscillates at \u03c9\u2080 = 1/\u221a(LC) while the amplitude decays at R/2L, so the current reverses and dies away.',
    value: `\u03c9\u2080 \u2248 ${(1 / Math.sqrt(PULSE_COIL_CORE.lHenry * PULSE_COIL_CORE.capF)).toFixed(0)} rad/s`,
    source: 'devices/quanta/pulse-coil.ts'
  },
  'wave-slice': {
    title: 'FDTD wave slice',
    body: 'A 2D TM_z finite-difference grid in normalized units with light slowed for display. Its source follows the coil current, so a front is launched when the current changes. A qualitative picture, not a field solution.',
    source: 'docs/adr/0010-fdtd-slice.md'
  },
  'faraday-disc-emf': {
    title: 'Faraday disc EMF',
    body: 'A solid disc of radius r spinning at \u03c9 in a uniform axial field B develops \u03b5 = \u00bd B \u03c9 r\u00b2 between axle and rim: motional EMF integrated along the radius.',
    unit: 'V',
    value: `B = ${HOMOPOLAR.bAxialT} T, r = ${HOMOPOLAR.discRadiusM} m`,
    source: 'devices/quanta/homopolar-generator.ts'
  },
  'disc-back-torque': {
    title: 'Back-torque on the disc',
    body: 'Current across the disc in the field feels a force that opposes the spin, \u03c4 = I B r/2. With I = \u03b5/R it grows linearly with speed, like viscous drag, which is what caps the disc speed.',
    unit: 'N\u00b7m',
    value: '\u03c4 = B\u00b2 r\u00b3 \u03c9 / 4R',
    source: 'devices/quanta/homopolar-generator.ts'
  },
  'halbach-rotation': {
    title: 'Halbach rotation step',
    body: 'Neighbouring magnets are turned a fixed angle from each other. At the ideal step (360\u00b0/N in the ring) the orientation rotates twice per lap and the field is steered to one side; the drive slider sweeps 0.65\u00d7 to 1.35\u00d7 of it.',
    source: 'physics/magnetic-field.ts buildHalbachSegments'
  },
  'thermal-leg': {
    title: 'Resolved thermoelectric leg',
    body: `One equivalent leg for the whole module, cut into ${PELTIER.legCells} cells that conduct to each other (${PELTIER.conductanceWK} W/K end to end) and are heated by the current (${PELTIER.rInternalOhm} \u03a9 in all). A cold block and a heat sink close the two ends; the sink sheds heat to the room at ${PELTIER.sinkWK} W/K. Each cell has its own temperature, so the leg has a profile rather than a single number.`,
    unit: 'K',
    source: 'devices/core/peltier-plant.ts'
  },
  'seebeck-coefficient': {
    title: 'Seebeck voltage',
    body: 'A temperature difference across a thermoelectric junction pair drives a voltage S \u0394T, and a current through it carries heat S I T from one junction to the other. The module multiplies a per-couple coefficient by the number of couples.',
    unit: 'V/K',
    value: `S \u2248 ${(PELTIER.seebeckVK * PELTIER.couples).toFixed(3)} V/K`,
    source: 'physics/constants.json peltier'
  },
  'hartmann-braking': {
    title: 'Hartmann braking',
    body: 'A conducting fluid moving across B drives a current through the load, and that current feels a force opposing the flow: (\u03c3B\u00b2/\u03c1) u times the share of the circuit\u2019s resistance that is the fluid\u2019s own. The brake grows with the square of the field, is zero on open circuit and largest on a short. Wall friction is the Hartmann profile\u2019s own shear, which also grows with the field as the layers thin.',
    value: 'du/dt = pump \u2212 (\u03c3B\u00b2/\u03c1 \u00b7 R\u1d62/(R\u1d62+R\u2097) + \u03bd\u03a6(Ha)/a\u00b2) u',
    source: 'physics/mhd-duct.ts'
  },
  'hartmann-number': {
    title: 'Hartmann number',
    body: 'Ha = B a \u221a(\u03c3 / \u03c1\u03bd) compares magnetic to viscous force across the gap. Small Ha is the parabolic profile of ordinary pipe flow; large Ha is a flat core with Hartmann layers a/Ha thick at the walls. It sets the profile the markers in the duct draw, and through the profile\u2019s wall shear the friction the plant\u2019s flow works against.',
    value: `Ha \u2248 ${(MHD.halfGapM * Math.sqrt(MHD.sigmaSm / (MHD.rhoKgM3 * MHD.nuM2s))).toFixed(0)} per tesla`,
    source: 'physics/hartmann.ts'
  },
  'gap-spring': {
    title: 'Virtual gap spring',
    body: 'Lift is modelled as F = k (target \u2212 gap), scaled by the drive, rather than computed from the magnet field. The gap settles where lift equals the floater\u2019s weight, a little below the target.',
    unit: 'N/m',
    value: `k = ${MAGLEV.kSpringNm} N/m`,
    source: 'physics/constants.json maglev'
  },
  'eddy-damping': {
    title: 'Eddy-current damping',
    body: 'A conductor moving in a magnetic field is braked by induced currents. Here it is a single damping coefficient on the gap velocity, large enough that the floater settles without oscillating.',
    unit: 'N\u00b7s/m',
    value: `c = ${MAGLEV.cDampNsm} N\u00b7s/m`,
    source: 'physics/constants.json maglev'
  },
  'induced-current': {
    title: 'Induced current',
    body: 'A changing magnetic flux through a closed conductor drives a current round it: EMF = −dΦ/dt, I = EMF/R. A shorted ring — or one slice of a copper tube’s wall — has almost no resistance, so a modest EMF drives amps. On the jumping ring the flux changes because the supply alternates; in the drop tube it changes because the magnet moves.',
    unit: 'A',
    source: 'Faraday’s law of induction'
  },
  'lenz-force': {
    title: 'Lenz’s law',
    body: 'An induced current always flows in the sense that opposes the change of flux that drives it, so the force it feels opposes the motion or the change behind it. On the jumping ring that opposition is a repulsion that lifts the ring; in the drop tube it is a drag that brakes the magnet. Either way it costs energy, which is why neither is a perpetual motion.',
    source: 'H. F. E. Lenz (1834)'
  },
  'terminal-velocity': {
    title: 'Terminal velocity',
    body: 'When a drag grows with speed, a falling body speeds up only until the drag equals its weight. For eddy drag F = k·v that speed is v_t = m·g/k, reached on the time scale τ = m/k — and it does not depend on how fast the body was going when the drag took hold.',
    unit: 'm/s',
    value: `v_t = ${dropTubeTerminalVelocity(DROP_TUBE.tubeSigmaMSm).toFixed(3)} m/s (copper tube)`,
    source: 'physics/constants.json dropTube'
  },
  'eddy-drag': {
    title: 'Eddy-current drag',
    body: 'For a point dipole falling on the axis of a thin-walled tube, summing the force on every slice of wall gives F = (45/1024)·(B_r·V)²·σ·w·v/a⁴: proportional to speed and to the wall’s conductivity σ, and very sensitive to the bore radius a. A thinner, worse-conducting or wider tube brakes less.',
    unit: 'N·s/m',
    value: `k = ${dropTubeDragCoeff(DROP_TUBE.tubeSigmaMSm).toFixed(3)} N·s/m (copper tube)`,
    source: 'Levin, da Silveira & Rizzato, Am. J. Phys. (2006)'
  },
  soc: {
    title: 'State of charge',
    body: 'Battery charge as a fraction, 0 to 1. In the LED/solar loop it changes at (gain \u2212 drain), with gain a small fixed fraction of drain, so it only falls.',
    value: 'gain \u2248 6% of drain',
    source: 'renderers/shared/device-physics.ts, cpp/src/plant/solar_plant.cpp'
  }
};

/** Map annotation / tour highlight ids → glossary keys */
/** Terms of the compact list in the SEG Learning section. */
export const SEG_GLOSSARY_COMPACT = ['stator', 'neodymium-metal', 'NdFeB', 'air-gap', 'B-field', 'flux', 'pickup-coil', 'seg-claims'];

export const HIGHLIGHT_GLOSSARY: Record<string, string> = {
  'inner-ring': 'NdFeB',
  'outer-ring': 'NdFeB',
  stator: 'stator',
  coil: 'pickup-coil',
  flux: 'flux',
  ionization: 'ionization',
  separator: 'air-gap',
  shaft: 'B-field',
  'vdg-belt': 'belt-charge',
  'vdg-sphere': 'sphere-capacitance',
  'vdg-spark': 'corona',
  'hall-strip': 'hall-voltage',
  'hall-probe': 'hall-coefficient',
  'hall-carrier': 'carrier-density',
  'lorentz-rails': 'armature-current',
  'lorentz-armature': 'lorentz-force',
  'lorentz-poles': 'bench-field',
  'xfmr-primary': 'primary-current',
  'xfmr-core': 'mutual-inductance',
  'xfmr-secondary': 'turns-ratio',
  'xfmr-coupling': 'coupling-coefficient',
  'kelvin-ring': 'induction-charging',
  'kelvin-bucket': 'positive-feedback',
  'kelvin-stream': 'kelvin-ceiling',
  'kelvin-spark': 'kelvin-breakdown'
};

export function glossaryForHighlight(highlightId: string | null | undefined): GlossaryEntry | null {
  const key = highlightId ? HIGHLIGHT_GLOSSARY[highlightId] : undefined;
  return key ? SEG_GLOSSARY[key] : null;
}
