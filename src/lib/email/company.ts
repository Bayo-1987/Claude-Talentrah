/**
 * The company's registered name and postal address, in one place, for every admin and promotional email (a sender must give a postal address in its mail) and for the privacy page, so the two cannot
 * drift. The registered company is Zimcrest Technologies; "Talentrah Technologies Ltd" is not registered, and no source file may say so (tests/email/footer-address.test.tsx pins the exact values and
 * that nothing else spells the address). Owner decision, 29 Nov 2026.
 */
export const COMPANY_LEGAL_NAME_AND_ADDRESS = "Zimcrest Technologies, JF4, Sky Memorial Complex, Zone 5, Wuse, Abuja, Nigeria";

/** The footer line of every admin and promotional email, and of the four recurring opt-out emails. */
export const COMPANY_ADDRESS_LINE = `Talentrah is built by ${COMPANY_LEGAL_NAME_AND_ADDRESS}`;
