#pragma once
// =============================================================
// seg_rotor.h  –  SEG roller plant: drive, magnetic hold, grip
//
// The C++ half; the TypeScript half is src/physics/seg-roller-plant.ts, the
// same steps in the same order, with the reasons written there (ADR-0024,
// `npm run test:golden`). Change them together.
// =============================================================

#include "../../../generated/seg-forces.h"

/// Floats only, in the order of SEG_STATE_SCALARS / SEG_STATE_RINGS
/// (src/physics/seg-roller-plant.ts): the app writes this struct through
/// getSegStatePtr() before a step and reads it back after, so the plant holds
/// nothing the session does not know.
struct SegState {
    float omega{0.f};        ///< orbit speed: inner ring's over 3000 rpm (`segOmega`)
    float corona{0.f};
    float energyLevel{0.f};
    float excitation{0.5f};  ///< excitation slider 0..1 (`magneticFieldStrength`)
    float loadOhm{100.f};    ///< pickup load resistor (`segLoadOhm`)
    float layoutIndex{0.f};  ///< row of SEG_FORCE_LAYOUTS
    float polarity{1.f};     ///< +1 alternating ring poles, -1 all the same way up
    float outM[3]{};         ///< per ring: rollers' distance out from the spacer, m
    float outMs[3]{};
    float upM[3]{};          ///< height above the thrust face, m
    float upMs[3]{};
    float spin[3]{};         ///< roller rim speed in units of `omega` (equal = no slip)
    float phase{0.f};        ///< drawn roller phase, rad (src/seg-kinematics.ts)
};

/// The layout a state runs: its magnets, masses and radii.
const power_gen::SegForceLayout& seg_layout(const SegState& s);

/// Pickup voltage of the operator's gauge, V (SEGOperatorState.computeTelemetry).
float seg_gauge_volts(const SegState& s);

/// One frame of the plant. `drive` 0..1; `brake` is an external load torque
/// opposing the motion, as a fraction of the full drive torque.
void seg_rotor_step(SegState& s, double dt, double drive, double brake);
