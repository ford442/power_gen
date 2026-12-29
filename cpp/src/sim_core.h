#pragma once
// =============================================================
// sim_core.h  –  SEG simulation core  (C++20, WASM-compatible)
// =============================================================
//
// Modes: SEG (roller drive / drag law), Heron (Bernoulli / Swamee–Jain head),
//        Kelvin (capacitive voltage + spark), Solar (battery SOC).
// Zero-copy: getParticleBufferPtr / getRollerStatePtr → HEAPF32 views.
// =============================================================

#include <cmath>
#include <cstdint>
#include <cstring>
#include <vector>

// ─────────────────────────────────────────────────────────────
// Vec3
// ─────────────────────────────────────────────────────────────
struct Vec3 {
    float x{0.f}, y{0.f}, z{0.f};

    Vec3() = default;
    Vec3(float x_, float y_, float z_) : x(x_), y(y_), z(z_) {}

    Vec3  operator+(const Vec3& o) const { return {x+o.x, y+o.y, z+o.z}; }
    Vec3  operator-(const Vec3& o) const { return {x-o.x, y-o.y, z-o.z}; }
    Vec3  operator*(float s)       const { return {x*s,   y*s,   z*s  }; }
    Vec3  operator/(float s)       const { return {x/s,   y/s,   z/s  }; }
    Vec3& operator+=(const Vec3& o) { x+=o.x; y+=o.y; z+=o.z; return *this; }
    Vec3& operator*=(float s)       { x*=s;   y*=s;   z*=s;   return *this; }

    float dot(const Vec3& o)   const { return x*o.x + y*o.y + z*o.z; }
    Vec3  cross(const Vec3& o) const {
        return { y*o.z - z*o.y, z*o.x - x*o.z, x*o.y - y*o.x };
    }
    float lengthSq() const { return x*x + y*y + z*z; }
    float length()   const { return std::sqrt(lengthSq()); }
    Vec3  normalized() const {
        float l = length();
        return l > 1e-12f ? *this * (1.f / l) : Vec3{};
    }
};

inline Vec3 operator*(float s, const Vec3& v) { return v * s; }

// ─────────────────────────────────────────────────────────────
// SimParticle  (32 bytes; mirrors src/shaders/common/particle.wgsl SimParticle.
// Interactive WebGPU path uses GpuParticle 16 B — see docs/SHADERS.md.)
// ─────────────────────────────────────────────────────────────
struct SimParticle {
    float x, y, z;
    float phase;
    float vx, vy, vz;
    float aux;   // Kelvin: charge; Solar: absorb flag; Heron: droplet life
};

// ─────────────────────────────────────────────────────────────
// SEGRollerState
// ─────────────────────────────────────────────────────────────
/// One roller as exported: everything here follows from the plant's SegState.
struct SEGRollerState {
    float omega;     ///< orbit rate, rad/s
    float angle;     ///< drawn orbit angle, rad
    float radius;
    float height;
    float baseAngle; ///< angle at phase 0, rad
};

// Packed roller export: 4 floats per roller for GPU instance upload
// [angle, omega, radius, height]
static constexpr int ROLLER_EXPORT_STRIDE = 4;

#include "../../generated/constants.h"
#include "../../generated/device-catalog.h"
#include "../../generated/plant-state.h"

// ─────────────────────────────────────────────────────────────
// Free functions
// ─────────────────────────────────────────────────────────────
Vec3  magneticDipoleField(Vec3 r, Vec3 m);
Vec3  magneticDipoleForce(Vec3 pos1, Vec3 m1, Vec3 pos2, Vec3 m2);
float axialBField(float z, float radius, float height, float Br);
/// Order-of-magnitude Halbach ring surface field vs gap (mirrors JS estimateHalbachFieldT).
float estimateHalbachFieldT(float gapM, float remanenceT = 0.f);
void  seg_particle_step(SimParticle& p, float omega, float corona, float dt);

// Mode-specific particle helpers
void heron_particle_step(SimParticle& p, float vExit, float dt, float simTime);
void kelvin_particle_step(SimParticle& p, float kelvinE, float dt, float simTime);
void solar_particle_step(SimParticle& p, float transmittance, float dt, float simTime);
void peltier_particle_step(SimParticle& p, float sinkN, float blockN, float dt, float simTime);
void mhd_particle_step(SimParticle& p, float flowU, float bField, float hartmannNumber, float dt, float simTime);

/// gpu-chores: packed f32 reduce. out[5] = {sum, min, max, sumSq, count}.
void chores_reduce_f32(const float* data, int count, float out[5]);
void chores_map_scale_f32(const float* in, float* out, int count, float scale, float bias);

struct ChoresReduceResult {
    float sum, min, max, sumSq, count;
};

/// gpu-chores WASM path (zero-copy, same idiom as getRollerStatePtr): JS asks
/// for a C++-owned scratch of `count` floats, writes them through HEAPF32 at
/// the returned byte offset, then calls a *_scratch(count) op. The offset is
/// valid until the next chores_scratch_ptr call (it may grow the heap, so read
/// HEAPF32 again after it).
uintptr_t chores_scratch_ptr(int count);
ChoresReduceResult chores_reduce_f32_scratch(int count);
/// In place: scratch[i] = scale * scratch[i] + bias (non-finite → 0).
void chores_map_scale_f32_scratch(int count, float scale, float bias);

/// gpu-chores FFT (analysis panel spectrum view; mirrors src/gpu-chores/fft-js.ts).
/// Largest padded transform; longer inputs are rejected (return 0).
constexpr int CHORES_FFT_MAX_N = 1 << 20;
/// Next power of two ≥ count (the zero-padded transform size), or 0 when
/// count is ≤ 0 or above CHORES_FFT_MAX_N.
int chores_fft_size(int count);
/// One-sided amplitude spectrum of `count` real samples in dB, N/2 + 1 bins
/// (N = chores_fft_size(count)): optional periodic Hann over the samples, zero
/// pad to N, |X[k]| scaled by 2/Σw (1/Σw at DC and Nyquist), 20·log10, clamped
/// at floorDb. Non-finite samples count as 0. `out` may alias `in`. Returns
/// the bin count (0 on bad input).
int chores_fft_db(const float* in, int count, bool hann, float floorDb, float* out);
/// Scratch form: reads `count` samples from the chores scratch and writes the
/// bins back over its head (bins ≤ count). Returns the bin count.
int chores_fft_db_scratch(int count, bool hann, float floorDb);

// SimMode comes from generated/device-catalog.h (physics/devices.json).
// Plant structs live beside their .cpp files (not defined here).

#include "plant/seg_rotor.h"
#include "plant/heron_plant.h"
#include "plant/kelvin_plant.h"
#include "plant/solar_plant.h"
#include "plant/peltier_plant.h"
#include "plant/mhd_plant.h"
#include "plant/maglev_plant.h"
#include "plant/homopolar_plant.h"
#include "plant/transformer_plant.h"
#include "plant/vdg_plant.h"
#include "plant/hall_plant.h"
#include "plant/lorentz_plant.h"
#include "plant/thomson_plant.h"
#include "plant/energy_network.h"
#include "plant/fdtd_tmz.h"
#include "circuit/circuit.h"
#include "twin/twin.h"

// ─────────────────────────────────────────────────────────────
// SEGSimulator
// ─────────────────────────────────────────────────────────────
class SEGSimulator {
public:
    static constexpr int RING_COUNTS[3]  = {
        power_gen::WasmSegDefaults::RING_COUNTS[0],
        power_gen::WasmSegDefaults::RING_COUNTS[1],
        power_gen::WasmSegDefaults::RING_COUNTS[2]
    };
    static constexpr float RING_RADII[3] = {
        power_gen::WasmSegDefaults::RING_RADII[0],
        power_gen::WasmSegDefaults::RING_RADII[1],
        power_gen::WasmSegDefaults::RING_RADII[2]
    };
    static constexpr int   MAX_ROLLERS   = power_gen::WasmSegDefaults::MAX_ROLLERS;
    static constexpr int   MAX_PARTICLES = power_gen::WasmSegDefaults::MAX_PARTICLES;

    SEGSimulator();

    void step(float dt, float loadTorque);
    void seedParticles(int count);
    void stepParticles(float dt);

    /// External load on a ring's rollers, opposing their motion, as a fraction
    /// of the full drive torque. The rings share one speed: it feels their mean.
    void setRingLoadTorque(int ring, float torque);
    void setRingLoadTorques(float tInner, float tMiddle, float tOuter);
    void stepWithPerRingTorques(float dt);

    void setMode(int mode);
    int  getMode() const;

    /// Drive setpoint 0..1 (SEG coils / Heron pump / Kelvin charge / Solar LED)
    void setDrive(float drive);
    float getDrive() const { return _drive; }

    // ── Mode plant accessors ──────────────────────────────────
    float getHeronHead() const { return _heron.head; }
    float getHeronVExit() const { return _heron.vExit; }
    float getHeronFlowLmin() const { return _heron.flowLmin; }
    float getHeronPressureKPa() const { return _heron.pressureKPa; }
    float getHeronHeadMax() const { return _heron.headMax; }
    /// The active layout preset's hydraulics (src/heron-layout.ts PRESET_DEFS):
    /// head ceiling, supply pipe, nozzle, discharge coefficient, relative
    /// roughness, and the head ODE's pump and drain rates.
    void setHeronLayout(float headMaxM, float pipeLengthM, float pipeDiameterM, float nozzleDiameterM,
                        float dischargeCoeff, float roughness, float pumpRate, float drainCoeff);
    float getKelvinVoltage() const { return _kelvin.voltage; }
    float getKelvinVoltageN() const { return _kelvin.voltageN; }
    float getKelvinE() const { return _kelvin.E; }
    float getKelvinSparkTimer() const { return _kelvin.sparkTimer; }
    float getKelvinVbreak() const { return _kelvin.vBreak; }
    float getKelvinSeedV() const { return _kelvin.seedV; }
    void  setKelvinSeedV(float seedV);
    // Share of the droplets' charge that reaches the collectors (0..1; < 0 = not measured = 1).
    float getKelvinCollectionEfficiency() const { return _kelvin.collectEff; }
    void  setKelvinCollectionEfficiency(float eff);
    float getSolarBattery() const { return _solar.batteryCharge; }
    float getPeltierHotK() const { return _peltier.hotK; }
    float getPeltierColdK() const { return _peltier.coldK; }
    float getPeltierDeltaT() const { return _peltier.deltaTK; }
    float getPeltierVoltage() const { return _peltier.voltageV; }
    float getPeltierCurrent() const { return _peltier.currentA; }
    float getPeltierPowerW() const { return _peltier.powerW; }
    float getPeltierCOP() const { return _peltier.cop; }
    float getPeltierQcW() const { return _peltier.qcW; }
    float getPeltierQhW() const { return _peltier.qhW; }
    /// Temperature of node i, cold block → heat sink (PeltierState::nodesK); ambient out of range.
    float getPeltierNodeK(int i) const {
        return (i >= 0 && i < PeltierState::NODES) ? _peltier.nodesK[i] : _peltier.ambientK;
    }
    int getPeltierNodeCount() const { return PeltierState::NODES; }
    float getPeltierLoadW() const { return _peltier.loadW; }
    float getPeltierPolarity() const { return _peltier.polarity < 0.f ? -1.f : 1.f; }
    /// Cold-block heat load, W (clamped to the catalog range when stepped).
    void setPeltierLoadW(float w) { _peltier.loadW = std::isfinite(w) ? w : 0.f; }
    /// Current direction: ≥ 0 cools the block, < 0 reverses.
    void setPeltierPolarity(float sign) { _peltier.polarity = sign < 0.f ? -1.f : 1.f; }
    float getMhdFlowU() const { return _mhd.flowU; }
    float getMhdBFieldT() const { return _mhd.bFieldT; }
    float getMhdHartmann() const { return _mhd.hartmann; }
    float getMhdVoltage() const { return _mhd.voltageV; }
    float getMhdCurrent() const { return _mhd.currentA; }
    float getMhdPowerW() const { return _mhd.powerW; }

    float getMaglevGap() const { return _maglev.gap; }
    float getMaglevGapVel() const { return _maglev.gapVel; }
    float getMaglevGapMm() const { return _maglev.gapMm; }
    float getMaglevFieldT() const { return _maglev.fieldT; }
    float getMaglevLiftN() const { return _maglev.liftN; }
    float getMaglevRpm() const { return _maglev.rpm; }

    float getHomopolarOmega() const { return _homopolar.omega; }
    float getHomopolarAngle() const { return _homopolar.angle; }
    float getHomopolarRpm() const { return _homopolar.rpm; }
    float getHomopolarEmfV() const { return _homopolar.emfV; }
    float getHomopolarCurrentA() const { return _homopolar.currentA; }
    float getHomopolarFieldT() const { return _homopolar.fieldT; }

    float getTransformerI1() const { return _transformer.i1; }
    float getTransformerI2() const { return _transformer.i2; }
    float getTransformerV1() const { return _transformer.v1; }
    float getTransformerV2() const { return _transformer.v2; }
    float getTransformerK() const { return _transformer.k; }
    float getTransformerFluxN() const { return _transformer.fluxN; }
    bool  getTransformerLeakage() const { return _transformer.leakage; }
    void  setTransformerLeakage(bool enabled);

    float getVdgVoltage() const { return _vdg.voltage; }
    float getVdgBeltMps() const { return _vdg.beltMps; }
    float getVdgChargeC() const { return _vdg.chargeC; }
    float getVdgSparkHz() const { return _vdg.sparkHz; }

    float getHallVoltage() const { return _hall.voltage; }
    float getHallCurrent() const { return _hall.current; }
    float getHallFieldT() const { return _hall.fieldT; }
    float getHallCoeff() const { return _hall.coeff; }
    bool  getHallCarrierMetal() const { return _hall.carrierMetal; }
    void  setHallCarrierMetal(bool metal);
    void  setHallFieldCoupledT(float fieldT);

    float getLorentzSledVms() const { return _lorentz.velocityMps; }
    float getLorentzCurrentA() const { return _lorentz.currentA; }
    float getLorentzFieldT() const { return _lorentz.fieldT; }
    float getLorentzForceN() const { return _lorentz.forceN; }
    float getLorentzPositionM() const { return _lorentz.positionM; }
    void  setLorentzFieldT(float fieldT);

    float getRingHeightM() const { return _thomson.heightM; }
    float getRingCurrentA() const { return _thomson.ringCurrentA; }
    float getRingPrimaryIA() const { return _thomson.primaryIA; }
    float getRingForceN() const { return _thomson.forceN; }
    float getRingCouplingK() const { return _thomson.couplingK; }
    float getRingVelocityMps() const { return _thomson.velocityMps; }

    // ── Shared integrators (core/integrate.h, docs/INTEGRATORS.md) ──
    /// Override the catalog `integrator` of every plant that runs on the
    /// shared integrators (homopolar, jumping-ring): 0 euler, 1 rk4,
    /// 2 dopri5, 3 ros23; -1 (or anything else) restores the catalog's.
    /// For benches and goldens — not saved in snapshots.
    void setIntegrator(int method);
    int  getIntegrator() const { return _integratorOverride; }
    /// Work counters since the last resetOdeStats(), over every shared-
    /// integrator step. Doubles: a long bench passes 2^24 RHS calls.
    double getOdeRhsEvals() const { return static_cast<double>(_odeStats.rhs); }
    double getOdeSteps() const { return static_cast<double>(_odeStats.steps); }
    double getOdeRejected() const { return static_cast<double>(_odeStats.rejected); }
    /// ros23 Jacobian builds (exact Dual ones for a DifferentiablePlant — not RHS calls).
    double getOdeJacobians() const { return static_cast<double>(_odeStats.jacobians); }
    void   resetOdeStats() { _odeStats = {}; }

    // ── Accessors ─────────────────────────────────────────────
    /// SEG inner ring: rad/s and RPM. segOmega = 1 is OMEGA_REF_RPM (3000).
    float getOmega()        const;
    float getRPM()          const;
    double getOmegaF64()    const { return static_cast<double>(getOmega()); }
    double getRPMF64()      const { return static_cast<double>(getRPM()); }
    float getAngle(int i)   const { return (i >= 0 && i < _numRollers) ? _rollers[i].angle : 0.f; }
    int   numRollers()      const { return _numRollers; }
    int   numParticles()    const { return _numParticles; }
    float getTime()         const { return _time; }

    Vec3  sampleBField(Vec3 worldPos) const;
    Vec3  rollerWorldPos(int i) const;
    float estimatePower() const;
    float magneticEnergyDensity() const;

    SimParticle getParticle(int i) const;

    // ── SEG plant state (plant/seg_rotor.h) ────────────────────
    /// Excitation slider 0..1: scales the drive torque and the pickup voltage.
    void setSegExcitation(float excitation);
    /// Pickup load resistor, ohm (> 0).
    void setSegLoadOhm(float ohm);
    /// Byte offset of the live SegState and its float count: the app writes its
    /// own SEG state there before a step and reads the result back.
    uintptr_t getSegStatePtr();
    const SegState& segState() const { return _seg; }
    int getSegStateFloatCount() const;

    // ── Zero-copy buffer views (WASM HEAPF32) ──────────────────
    /// Byte offset of particle array in WASM heap (use with HEAPF32).
    uintptr_t getParticleBufferPtr() const;
    /// Number of floats in particle buffer (numParticles * 8).
    int getParticleFloatCount() const;
    /// Packed roller state [angle, omega, radius, height] * numRollers.
    /// Call packRollerState() first (also called by step).
    uintptr_t getRollerStatePtr() const;
    int getRollerStateFloatCount() const;
    void packRollerState();

    /// Energy / mode scalar for telemetry (0..1-ish)
    float getEnergyLevel() const;

    // ── Lab energy bus (ADR-0004 Phase B) ─────────────────────
    /// Replace edge list. Flat layout per edge: fromMode, toMode, maxWatts, efficiency, latencyS.
    void setNetworkEdges(const std::vector<float>& flatEdges);
    /// Same, from `count` floats at `flatEdges` (the C ABI stages them in the scratch).
    void setNetworkEdges(const float* flatEdges, int count);
    int  getNetworkEdgeCount() const { return static_cast<int>(_networkEdges.size()); }
    /// Per-mode energyLevel (0..1) and enabled flags (0/1), length ENERGY_NETWORK_MODE_COUNT.
    void updateEnergyNetwork(
        bool couplingEnabled,
        float segPowerW,
        float segEfficiencyPct,
        const std::vector<float>& energyLevels,
        const std::vector<int>& enabledFlags);
    /// WASM per-frame path: JS writes energy levels at [0, modeCount) and
    /// enabled flags (0/1) at [modeCount, 2*modeCount) of the scratch returned
    /// by getScratchPtr(2*modeCount), then calls this. No JS-side vectors.
    void updateEnergyNetworkFromScratch(
        bool couplingEnabled,
        float segPowerW,
        float segEfficiencyPct,
        int modeCount);
    /// Byte offset of a C++-owned float scratch of at least `count` floats
    /// (use with HEAPF32; re-read HEAPF32 afterwards, the resize may grow it).
    uintptr_t getScratchPtr(int count);
    EnergyNetworkSummary getNetworkSummary() const { return _networkSummary; }
    float getNetworkEdgeAllocatedW(int edgeIndex) const;
    EnergyNetworkDevicePower getNetworkDevicePower(int mode) const;

    // ── Plant snapshots (#224 §2) ─────────────────────────────
    // Layout = physics/devices.json `state` blocks, codegen'd into
    // generated/plant-state{,-impl}.h. Same scratch idiom as the energy bus:
    //   save: n = plantSave(mode); ptr = getScratchPtr(n); read n floats
    //   load: ptr = getScratchPtr(n); write n floats; plantLoad(mode, n, hash)
    /// Floats in one mode's snapshot (0 for an unknown mode).
    int  plantStateSize(int mode) const;
    /// Write `mode`'s plant state into the scratch; returns the float count.
    int  plantSave(int mode);
    /// Restore `mode`'s plant from the scratch. Refuses (false, nothing
    /// changed) a layout-hash or count mismatch, or a non-finite value.
    bool plantLoad(int mode, int count, uint32_t layoutHash);

    static const char* version();

private:
    SegState       _seg;
    SEGRollerState _rollers[MAX_ROLLERS]{};
    int            _numRollers{0};

    // Sized at seedParticles(), not inline: a MAX_PARTICLES array put 1.6 MB
    // (50k × 32 B) into every SEGSimulator, seeded or not. The zero-copy view
    // re-reads getParticleBufferPtr() on every call (src/wasm/sim.ts), so a
    // reseed that reallocates is safe.
    std::vector<SimParticle> _particles;
    int            _numParticles{0};

    // Contiguous export for rollers (GPU upload)
    float          _rollerExport[MAX_ROLLERS * ROLLER_EXPORT_STRIDE]{};

    float          _time{0.f};
    float          _Br{PhysicsConstants::Br_DEFAULT};
    float          _drive{0.f};

    int            _mode{ SIM_MODE_SEG };
    float          _ringLoadTorques[3]{ 0.f, 0.f, 0.f };

    HeronState     _heron;
    KelvinState    _kelvin;
    SolarState     _solar;
    PeltierState   _peltier;
    MHDState       _mhd;
    MaglevState      _maglev;
    HomopolarState   _homopolar;
    TransformerState _transformer;
    VdgState         _vdg;
    HallState        _hall;
    LorentzState     _lorentz;
    ThomsonState     _thomson;

    int                _integratorOverride{-1};
    sim_core::StepStats _odeStats{};
    sim_core::Integrator _odeMethod(sim_core::Integrator catalogDefault) const {
        return (_integratorOverride >= 0 && _integratorOverride <= 3)
            ? static_cast<sim_core::Integrator>(_integratorOverride)
            : catalogDefault;
    }

    // Lab energy bus state
    std::vector<EnergyNetworkEdgeSpec> _networkEdges;
    std::vector<float>                 _networkEdgeAllocatedW;
    EnergyNetworkDevicePower           _networkDevicePower[ENERGY_NETWORK_MODE_COUNT]{};
    EnergyNetworkSummary               _networkSummary{};
    std::vector<float>                 _scratch;

    void _updateEnergyNetwork(
        bool couplingEnabled,
        float segPowerW,
        float segEfficiencyPct,
        const float* energyLevels, int levelCount,
        const float* enabledFlags, int flagCount);
    void _initRollers();
    void _stepHeron(float dt);
    void _stepKelvin(float dt);
    void _stepSolar(float dt);
    void _stepPeltier(float dt);
    void _stepMHD(float dt);
    void _stepMaglev(float dt);
    void _stepHomopolar(float dt);
    void _stepTransformer(float dt);
    void _stepVdg(float dt);
    void _stepHall(float dt);
    void _stepLorentz(float dt);
    void _stepThomson(float dt);
    void _placeRollers();
    void _stepSeg(float dt);
};

inline const char* sim_core_version() { return SEGSimulator::version(); }
