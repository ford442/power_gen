// =============================================================
// seg_plant.cpp  –  SEG magnetic-field utilities, particles, roller export.
// The roller plant itself is seg_rotor.{h,cpp}.
// =============================================================

#include "../sim_core.h"
#include "plant_common.h"

using namespace plant_common;

// ─────────────────────────────────────────────────────────────
// Magnetic field / force utilities
// ─────────────────────────────────────────────────────────────

Vec3 magneticDipoleField(Vec3 r, Vec3 m) {
    constexpr float K = PhysicsConstants::MU_0 / (4.f * PhysicsConstants::PI);
    float r2   = r.lengthSq();
    float r_   = std::sqrt(r2);
    if (r_ < 1e-9f) return {};
    Vec3  rhat = r * (1.f / r_);
    float mr   = m.dot(rhat);
    float r3   = r_ * r2;
    return (rhat * (3.f * mr) - m) * (K / r3);
}

Vec3 magneticDipoleForce(Vec3 pos1, Vec3 m1, Vec3 pos2, Vec3 m2) {
    constexpr float H = 1e-5f;
    auto B = [&](Vec3 p) { return magneticDipoleField(p - pos1, m1); };
    float fx = m2.dot(B({pos2.x+H, pos2.y,   pos2.z  }) - B({pos2.x-H, pos2.y,   pos2.z  })) / (2.f * H);
    float fy = m2.dot(B({pos2.x,   pos2.y+H, pos2.z  }) - B({pos2.x,   pos2.y-H, pos2.z  })) / (2.f * H);
    float fz = m2.dot(B({pos2.x,   pos2.y,   pos2.z+H}) - B({pos2.x,   pos2.y,   pos2.z-H})) / (2.f * H);
    return {fx, fy, fz};
}

float axialBField(float z, float radius, float height, float Br) {
    float h2 = height * 0.5f;
    float r2 = radius * radius;
    float zp = z + h2;
    float zm = z - h2;
    return 0.5f * Br * (zp / std::sqrt(r2 + zp*zp) - zm / std::sqrt(r2 + zm*zm));
}

float estimateHalbachFieldT(float gapM, float remanenceT) {
    float Br = remanenceT > 0.f ? remanenceT : PhysicsConstants::Br_DEFAULT;
    constexpr float R = 0.028f;
    constexpr float FOUR_PI = 4.f * PhysicsConstants::PI;
    float B0 = Br * PhysicsConstants::MU_0 / FOUR_PI
             * (2.f * PhysicsConstants::PI * R) / std::max(gapM, 0.002f);
    return std::min(1.2f, B0 * 8.f);
}

// ─────────────────────────────────────────────────────────────
// SEG particle dynamics
// ─────────────────────────────────────────────────────────────

void seg_particle_step(SimParticle& p, float omega, float corona, float dt) {
    float rXZ = std::sqrt(p.x*p.x + p.z*p.z);
    float r = std::max(rXZ, 1e-4f);
    float radialX  =  p.x / r;
    float radialZ  =  p.z / r;
    float tangentX = -radialZ;
    float tangentZ =  radialX;
    float vXZ_tan = p.vx * tangentX + p.vz * tangentZ;
    float vXZ_rad = p.vx * radialX  + p.vz * radialZ;
    float R = 3.5f;
    if (std::abs(r - 5.5f) < std::abs(r - R)) R = 5.5f;
    if (std::abs(r - 7.5f) < std::abs(r - R)) R = 7.5f;
    float vTarget = omega * R * 1.2f;
    float aTan = (vTarget - vXZ_tan) * 3.f;
    float aRad = -(r - R) * 26.f - vXZ_rad * 4.f;
    float aY   = -p.y * 9.f - p.vy * 3.f;
    float aXZ_x = tangentX * aTan + radialX * aRad;
    float aXZ_z = tangentZ * aTan + radialZ * aRad;
    float turb1 = std::sin(p.phase * 31.4f) * 0.045f;
    float turb2 = std::cos(p.phase * 17.8f) * 0.032f;
    float turb3 = std::sin(p.phase * 43.2f) * 0.028f;
    aXZ_x += (turb1 + turb2 * radialX) * corona;
    aY    += turb3 * corona;
    aXZ_z += (turb1 * radialZ - turb2) * corona;
    p.vx += aXZ_x * dt; p.vy += aY * dt; p.vz += aXZ_z * dt;
    p.x  += p.vx  * dt; p.y  += p.vy * dt; p.z  += p.vz  * dt;
}

// ─────────────────────────────────────────────────────────────
// SEGSimulator — SEG-specific methods
// ─────────────────────────────────────────────────────────────

/// Roller angles and speeds follow the plant's one speed and drawn phase, in
/// scene units: rings share a speed along the orbit, so a rate falls as 1/R.
/// The angles are src/seg-kinematics.ts's.
void SEGSimulator::_placeRollers() {
    constexpr double TAU = 6.28318530717958647692;
    constexpr double RING_STAGGER = 0.22;
    const power_gen::SegForceLayout& layout = seg_layout(_seg);
    _numRollers = 0;
    for (int ring = 0; ring < layout.ringCount; ++ring) {
        const power_gen::SegForceRing& row = layout.rings[ring];
        const double ratio = layout.rings[0].orbitM / row.orbitM;
        for (int i = 0; i < row.count && _numRollers < MAX_ROLLERS; ++i) {
            SEGRollerState& r = _rollers[_numRollers++];
            const double angle = std::fmod(TAU * i / row.count + RING_STAGGER * ring + 2.0 * _seg.phase * ratio, TAU);
            r.angle  = static_cast<float>(angle < 0.0 ? angle + TAU : angle);
            r.omega  = getOmega() * static_cast<float>(ratio);
            r.radius = static_cast<float>((row.orbitM + _seg.outM[ring]) * layout.sceneUnitsPerM);
            r.height = static_cast<float>(_seg.upM[ring] * layout.sceneUnitsPerM);
        }
    }
    packRollerState();
}

void SEGSimulator::_stepSeg(float dt) {
    const double brake = (static_cast<double>(_ringLoadTorques[0]) + _ringLoadTorques[1] + _ringLoadTorques[2]) / 3.0;
    seg_rotor_step(_seg, dt, _drive, brake);
    _placeRollers();
}

float SEGSimulator::getOmega() const {
    return _seg.omega * static_cast<float>(power_gen::SegDriveConstants::OMEGA_REF_RPM) * PhysicsConstants::TAU / 60.f;
}

float SEGSimulator::getRPM() const {
    return _seg.omega * static_cast<float>(power_gen::SegDriveConstants::OMEGA_REF_RPM);
}

void SEGSimulator::setSegExcitation(float excitation) {
    if (std::isfinite(excitation)) _seg.excitation = clampf(excitation, 0.f, 1.f);
}

void SEGSimulator::setSegLoadOhm(float ohm) {
    if (std::isfinite(ohm) && ohm > 0.f) _seg.loadOhm = ohm;
}

void SEGSimulator::setSegLayout(int index) {
    if (index < 0 || index >= power_gen::SEG_FORCE_LAYOUT_COUNT) return;
    _seg.layoutIndex = static_cast<float>(index);
    _placeRollers();
}

void SEGSimulator::setSegPolarity(int polarity) {
    _seg.polarity = polarity < 0 ? -1.f : 1.f;
}

uintptr_t SEGSimulator::getSegStatePtr() {
    return reinterpret_cast<uintptr_t>(&_seg);
}

int SEGSimulator::getSegStateFloatCount() const {
    return static_cast<int>(sizeof(SegState) / sizeof(float));
}

Vec3 SEGSimulator::sampleBField(Vec3 worldPos) const {
    Vec3 total{};
    for (int i = 0; i < _numRollers; ++i) {
        Vec3 rPos = rollerWorldPos(i);
        Vec3 r = worldPos - rPos;
        Vec3 m{0.f, _Br * 1e-4f, 0.f};
        total += magneticDipoleField(r, m);
    }
    return total;
}

Vec3 SEGSimulator::rollerWorldPos(int i) const {
    if (i < 0 || i >= _numRollers) return {};
    const SEGRollerState& r = _rollers[i];
    return { std::cos(r.angle) * r.radius, r.height, std::sin(r.angle) * r.radius };
}

float SEGSimulator::magneticEnergyDensity() const {
    float B = axialBField(0.f, 0.05f, 0.025f, _Br);
    return (B * B) / (2.f * PhysicsConstants::MU_0);
}

void SEGSimulator::packRollerState() {
    for (int i = 0; i < _numRollers; ++i) {
        int b = i * ROLLER_EXPORT_STRIDE;
        _rollerExport[b + 0] = _rollers[i].angle;
        _rollerExport[b + 1] = _rollers[i].omega;
        _rollerExport[b + 2] = _rollers[i].radius;
        _rollerExport[b + 3] = _rollers[i].height;
    }
}
