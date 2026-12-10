'use strict';

const { berEncode, Model, Types } = require('emberplus-connection');
const { GPIO_COUNT } = require('./buttonLayout');
const INPUTS = '1.1.1';
const OUTPUTS = '1.1.2';

function directoryRequest(path = '') {
    const command = { type: 'COMMAND', number: 32, dirFieldMask: 'ALL' };
    return berEncode([path ? new Model.QualifiedElementImpl(path, {
        type: [INPUTS, OUTPUTS].includes(path) ? 'MATRIX' : 'NODE'
    }, { 0: new Model.NumberedTreeNodeImpl(0, command) })
        : new Model.NumberedTreeNodeImpl(0, command)], Types.RootType.Elements);
}

function feedbackRequest(targets, active) {
    if (!targets.length || targets.some(n => !Number.isInteger(n) || n < 0 || n >= GPIO_COUNT)) {
        throw new Error('Feedback targets must be within GPI 1–80.');
    }
    return berEncode([new Model.QualifiedElementImpl(INPUTS, {
        type: 'MATRIX', connections: Object.fromEntries(targets.map(target => [target, {
            target, sources: [0], operation: active ? 'CONNECT' : 'DISCONNECT'
        }]))
    })], Types.RootType.Elements);
}

function elements(root, parentPath = '') {
    const result = [];
    for (const node of Object.values(root || {})) {
        if (!node || typeof node !== 'object' || !node.contents) continue;
        const path = typeof node.path === 'string' ? node.path
            : parentPath ? `${parentPath}.${node.number}` : String(node.number);
        result.push({ path, contents: node.contents });
        if (node.children) result.push(...elements(node.children, path));
    }
    return result;
}

class MatrixState {
    constructor() { this.states = new Map(); this.metadata = {}; }

    apply(matrix) {
        for (const key of ['identifier', 'description', 'targetCount', 'sourceCount', 'addressingMode', 'matrixType']) {
            if (matrix[key] !== undefined && matrix[key] !== '') this.metadata[key] = matrix[key];
        }
        if ((this.metadata.sourceCount !== undefined && this.metadata.sourceCount !== 1) ||
            (this.metadata.addressingMode !== undefined && this.metadata.addressingMode !== 'LINEAR') ||
            (this.metadata.targetCount !== undefined && this.metadata.targetCount < GPIO_COUNT)) {
            throw new Error('Expected a linear Calrec GPIO matrix with one source and at least 80 targets.');
        }
        const changes = [];
        const locked = [];
        for (const connection of Object.values(matrix.connections || {})) {
            const target = connection.target;
            if (!Number.isInteger(target) || target < 0 || target >= GPIO_COUNT) continue;
            if (connection.disposition === 'LOCKED') { locked.push(target); continue; }
            if (connection.disposition === 'PENDING') continue;
            const previous = this.states.get(target);
            const operation = connection.operation || 'ABSOLUTE';
            const sources = connection.sources || [];
            let active;
            if (operation === 'ABSOLUTE') active = sources.includes(0);
            else if (previous !== undefined && ['CONNECT', 'DISCONNECT'].includes(operation)) {
                active = sources.includes(0) ? operation === 'CONNECT' : previous;
            } else continue;
            this.states.set(target, active);
            if (previous !== active) changes.push({ gpo: target + 1, target, active, initial: previous === undefined });
        }
        return { changes, locked };
    }

    get ready() { return this.states.size === GPIO_COUNT; }
}

module.exports = { INPUTS, OUTPUTS, directoryRequest, feedbackRequest, elements, MatrixState };
