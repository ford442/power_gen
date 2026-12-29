#pragma once
// =============================================================
// seg_rotor.h  –  SEG roller plant state and step
//
// The C++ half of the one drive / drag law; the TypeScript half is
// src/physics/seg-roller-plant.ts (ADR-0002, `npm run test:golden`).
// Change them together.
// =============================================================

/// Floats only, in the order of SEG_STATE_KEYS (src/physics/seg-roller-plant.ts):
/// the app writes this struct through getSegStatePtr() before a step and reads
/// it back after, so the plant holds nothing the session does not know.
struct SegState {
    float omega{0.f};       ///< inner-ring speed / 3000 rpm (`segOmega`)
    float corona{0.f};
    float energyLevel{0.f};
    float excitation{0.5f}; ///< excitation slider 0..1 (`magneticFieldStrength`)
    float loadOhm{100.f};   ///< pickup load resistor (`segLoadOhm`)
    float phase{0.f};       ///< drawn roller phase, rad (src/seg-kinematics.ts)
};

/// Pickup voltage of the operator's gauge, V (SEGOperatorState.computeTelemetry).
float seg_gauge_volts(const SegState& s);

/// Eddy + viscous drag per unit speed, in units of full drive.
double seg_drag_factor(double w);

/// One frame of the plant. `drive` 0..1; `brake` is an external load torque
/// opposing the motion, as a fraction of the full drive torque.
void seg_rotor_step(SegState& s, double dt, double drive, double brake);
