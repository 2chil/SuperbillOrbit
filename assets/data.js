/* SuperbillOrbit — reference data (plain-language presets, public code sets, GFE model notice)
   No network requests: everything in this file is bundled locally. */
(function () {
  "use strict";

  // Common outpatient mental-health CPT code numbers. Descriptions here are short,
  // plain-language summaries written for this tool — not AMA CPT descriptors.
  // CPT® is a registered trademark of the American Medical Association.
  var CPT_PRESETS = [
    { code: "90837", label: "Individual therapy — 60 min", minutes: 60 },
    { code: "90834", label: "Individual therapy — 45 min", minutes: 45 },
    { code: "90832", label: "Individual therapy — 30 min", minutes: 30 },
    { code: "90791", label: "Diagnostic evaluation (intake)", minutes: 60 },
    { code: "90847", label: "Family / couples therapy — 50 min (client present)", minutes: 50 },
    { code: "90846", label: "Family therapy — 50 min (client not present)", minutes: 50 },
    { code: "90853", label: "Group psychotherapy", minutes: 90 },
    { code: "90839", label: "Crisis psychotherapy — first 60 min", minutes: 60 },
    { code: "90840", label: "Crisis psychotherapy — each additional 30 min", minutes: 30 },
    { code: "90833", label: "Psychotherapy add-on — 30 min (with E/M service)", minutes: 30 },
    { code: "90836", label: "Psychotherapy add-on — 45 min (with E/M service)", minutes: 45 },
    { code: "90838", label: "Psychotherapy add-on — 60 min (with E/M service)", minutes: 60 },
    { code: "99417", label: "Prolonged outpatient E/M — each 15 min", minutes: 15 }
  ];

  var POS_OPTIONS = [
    { code: "11", label: "11 — Office" },
    { code: "02", label: "02 — Telehealth (not patient's home)" },
    { code: "10", label: "10 — Telehealth (patient's home)" },
    { code: "12", label: "12 — Home" },
    { code: "03", label: "03 — School" },
    { code: "01", label: "01 — Pharmacy" },
    { code: "09", label: "09 — Prison" },
    { code: "13", label: "13 — Assisted living facility" },
    { code: "14", label: "14 — Group home" },
    { code: "21", label: "21 — Inpatient hospital" },
    { code: "22", label: "22 — On-campus outpatient hospital" },
    { code: "24", label: "24 — Ambulatory surgical center" },
    { code: "49", label: "49 — Independent clinic" },
    { code: "50", label: "50 — Federally qualified health center" },
    { code: "53", label: "53 — Community mental health center" },
    { code: "57", label: "57 — Non-residential substance use facility" }
  ];

  var MODIFIER_SUGGESTIONS = ["95", "93", "GT", "HO", "AH", "AJ", "GQ", "FQ", "U5", "U6"];

  // US states + DC with the most common *counselor* license title used in that state.
  // Credential titles vary by profession (psychologist, LCSW, LMFT …) — this is a helper, not a rule.
  var STATE_LICENSES = {
    AL: { name: "Alabama", lic: "LPC" },
    AK: { name: "Alaska", lic: "LPC" },
    AZ: { name: "Arizona", lic: "LPC" },
    AR: { name: "Arkansas", lic: "LPC" },
    CA: { name: "California", lic: "LPCC" },
    CO: { name: "Colorado", lic: "LPC" },
    CT: { name: "Connecticut", lic: "LPC" },
    DE: { name: "Delaware", lic: "LPCMH" },
    DC: { name: "District of Columbia", lic: "LPC" },
    FL: { name: "Florida", lic: "LMHC" },
    GA: { name: "Georgia", lic: "LPC" },
    HI: { name: "Hawaii", lic: "LMHC" },
    ID: { name: "Idaho", lic: "LPC" },
    IL: { name: "Illinois", lic: "LCPC" },
    IN: { name: "Indiana", lic: "LMHC" },
    IA: { name: "Iowa", lic: "LMHC" },
    KS: { name: "Kansas", lic: "LCPC" },
    KY: { name: "Kentucky", lic: "LPCC" },
    LA: { name: "Louisiana", lic: "LPC" },
    ME: { name: "Maine", lic: "LCPC" },
    MD: { name: "Maryland", lic: "LCPC" },
    MA: { name: "Massachusetts", lic: "LMHC" },
    MI: { name: "Michigan", lic: "LPC" },
    MN: { name: "Minnesota", lic: "LPCC" },
    MS: { name: "Mississippi", lic: "LPC" },
    MO: { name: "Missouri", lic: "LPC" },
    MT: { name: "Montana", lic: "LCPC" },
    NE: { name: "Nebraska", lic: "LIMHP" },
    NV: { name: "Nevada", lic: "LCPC" },
    NH: { name: "New Hampshire", lic: "LCMHC" },
    NJ: { name: "New Jersey", lic: "LPC" },
    NM: { name: "New Mexico", lic: "LPCC" },
    NY: { name: "New York", lic: "LMHC" },
    NC: { name: "North Carolina", lic: "LCMHC" },
    ND: { name: "North Dakota", lic: "LPCC" },
    OH: { name: "Ohio", lic: "LPCC" },
    OK: { name: "Oklahoma", lic: "LPC" },
    OR: { name: "Oregon", lic: "LPC" },
    PA: { name: "Pennsylvania", lic: "LPC" },
    RI: { name: "Rhode Island", lic: "LMHC" },
    SC: { name: "South Carolina", lic: "LPC" },
    SD: { name: "South Dakota", lic: "LPC-MH" },
    TN: { name: "Tennessee", lic: "LPC-MHSP" },
    TX: { name: "Texas", lic: "LPC" },
    UT: { name: "Utah", lic: "CMHC" },
    VT: { name: "Vermont", lic: "LCMHC" },
    VA: { name: "Virginia", lic: "LPC" },
    WA: { name: "Washington", lic: "LMHC" },
    WV: { name: "West Virginia", lic: "LPC" },
    WI: { name: "Wisconsin", lic: "LPC" },
    WY: { name: "Wyoming", lic: "LPC" }
  };

  // Small public-domain subset of ICD-10-CM mental/behavioral health codes (CDC/NCHS).
  // Description text is a plain-language aid; verify the exact code for the claim.
  var ICD10_COMMON = {
    "F20.9": "Schizophrenia, unspecified",
    "F29": "Unspecified psychosis not due to a substance or known physiological condition",
    "F31.9": "Bipolar disorder, unspecified",
    "F31.81": "Bipolar II disorder",
    "F32.1": "Major depressive disorder, single episode, moderate",
    "F32.9": "Major depressive disorder, single episode, unspecified",
    "F33.1": "Major depressive disorder, recurrent, moderate",
    "F33.2": "Major depressive disorder, recurrent severe without psychotic features",
    "F33.9": "Major depressive disorder, recurrent, unspecified",
    "F34.1": "Persistent depressive disorder (dysthymia)",
    "F40.10": "Social anxiety disorder, unspecified",
    "F41.0": "Panic disorder",
    "F41.1": "Generalized anxiety disorder",
    "F42.9": "Obsessive-compulsive disorder, unspecified",
    "F43.10": "Post-traumatic stress disorder, unspecified",
    "F43.12": "Post-traumatic stress disorder, chronic",
    "F43.20": "Adjustment disorder, unspecified",
    "F43.21": "Adjustment disorder with depressed mood",
    "F43.23": "Adjustment disorder with mixed anxiety and depressed mood",
    "F50.2": "Bulimia nervosa",
    "F50.9": "Eating disorder, unspecified",
    "F51.01": "Primary insomnia",
    "F53.0": "Postpartum depression, unspecified",
    "F60.3": "Borderline personality disorder",
    "F84.0": "Autism spectrum disorder",
    "F90.0": "Attention-deficit hyperactivity disorder, predominantly inattentive type",
    "F90.2": "Attention-deficit hyperactivity disorder, combined type",
    "F99": "Mental disorder, not otherwise specified",
    "F10.20": "Alcohol dependence, uncomplicated",
    "F11.20": "Opioid dependence, uncomplicated",
    "R45.851": "Suicidal ideations"
  };

  var FREQUENCY_OPTIONS = [
    { value: "weekly", label: "Weekly (1× per week)", perWeek: 1 },
    { value: "twice-weekly", label: "2× per week", perWeek: 2 },
    { value: "biweekly", label: "Every 2 weeks", perWeek: 0.5 },
    { value: "monthly", label: "Monthly", perWeek: 12 / 52 },
    { value: "one-time", label: "One-time", perWeek: 0 }
  ];

  // Standard "Right to a Good Faith Estimate" notice language (CMS model notice,
  // 45 CFR §149.610). The phone / website line is the CMS public help line.
  var GFE_NOTICE = {
    title: "Your Right to a Good Faith Estimate",
    paragraphs: [
      "You have the right to receive a Good Faith Estimate for the total expected cost of any non-emergency items or services. This includes related costs like medical tests, prescription drugs, equipment, and hospital fees.",
      "Make sure your health care provider gives you a Good Faith Estimate in writing at least 1 business day before your medical service or item. You can also ask your health care provider, and any other provider you choose, for a Good Faith Estimate before you schedule an item or service.",
      "If you receive a bill that is at least $400 more than your Good Faith Estimate, you can dispute the bill.",
      "Make sure to save a copy or picture of your Good Faith Estimate. For questions or more information about your right to a Good Faith Estimate, visit www.cms.gov/nosurprises or call 1-800-985-3059."
    ],
    additional: [
      "This Good Faith Estimate shows the costs of items and services that are reasonably expected for your health care needs for an item or service. It is based on information known at the time the estimate was created and does not include any unknown or unexpected costs that may arise during treatment. You could be charged more if complications or special circumstances occur.",
      "There may be additional items or services recommended as part of your course of care that must be scheduled or requested separately and are not reflected in this Good Faith Estimate.",
      "This Good Faith Estimate is not a contract and does not require you to pay for the items or services listed. It is valid for 12 months from the date it is issued unless a longer period is shown."
    ],
    source: "Standard notice based on the CMS Right to a Good Faith Estimate model notice (No Surprises Act, 45 CFR §149.610). Verify current federal requirements independently."
  };

  window.SB_DATA = {
    APP_NAME: "SuperbillOrbit",
    CPT_PRESETS: CPT_PRESETS,
    POS_OPTIONS: POS_OPTIONS,
    MODIFIER_SUGGESTIONS: MODIFIER_SUGGESTIONS,
    STATE_LICENSES: STATE_LICENSES,
    ICD10_COMMON: ICD10_COMMON,
    FREQUENCY_OPTIONS: FREQUENCY_OPTIONS,
    GFE_NOTICE: GFE_NOTICE
  };
})();
