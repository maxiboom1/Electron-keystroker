'use strict';

const BANK_COUNT = 4;
const BUTTONS_PER_BANK = 9;
const BUTTON_COUNT = BANK_COUNT * BUTTONS_PER_BANK;
const GPIO_COUNT = 80;

function collectionFor(kind) {
    if (kind === 'cue') return 'cues';
    if (kind === 'shotbox') return 'shotboxes';
    throw new Error('Unknown button type.');
}

function buttonNumber(value) {
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1 || number > BUTTON_COUNT) throw new Error('Button must be 1–36.');
    return number;
}

function bankFor(kind, value) {
    collectionFor(kind);
    return { kind, bank: Math.floor((buttonNumber(value) - 1) / BUTTONS_PER_BANK) + 1 };
}

function validateBank(value) {
    collectionFor(value?.kind);
    const bank = Number(value.bank);
    if (!Number.isInteger(bank) || bank < 1 || bank > BANK_COUNT) throw new Error('Bank must be 1–4.');
    return { kind: value.kind, bank };
}

module.exports = { BANK_COUNT, BUTTONS_PER_BANK, BUTTON_COUNT, GPIO_COUNT, collectionFor, buttonNumber, bankFor, validateBank };
