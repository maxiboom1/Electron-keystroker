'use strict';

const { berEncode, Model, Types } = require('emberplus-connection');

// This utility has exactly one outgoing Ember command: GetDirectory (32).
// It never constructs parameter writes, matrix mutations or function invocations.
function directoryRequest(path = '', connectionsOnly = false) {
    const command = { type: Model.ElementType.Command, number: 32,
        dirFieldMask: connectionsOnly ? 'CONNECTIONS' : 'ALL' };
    const node = path
        ? new Model.QualifiedElementImpl(path, {
            type: path.split('.').length === 3 ? Model.ElementType.Matrix : Model.ElementType.Node
        }, { 0: new Model.NumberedTreeNodeImpl(0, command) })
        : new Model.NumberedTreeNodeImpl(0, command);
    return berEncode([node], Types.RootType.Elements);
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

class MatrixTracker {
    constructor(path = '1.1.2', count = 20) {
        this.path = path;
        this.count = count;
        this.reset();
    }

    reset() {
        this.states = new Map();
        this.metadata = {};
        this.reports = 0;
    }

    accept(root, packetId) {
        const events = [];
        for (const node of elements(root)) {
            if (node.path !== this.path || node.contents.type !== Model.ElementType.Matrix) continue;
            this.reports++;
            const matrix = node.contents;
            for (const key of ['identifier', 'description', 'matrixType', 'addressingMode', 'targetCount', 'sourceCount']) {
                if (matrix[key] !== undefined && this.metadata[key] !== matrix[key]) {
                    this.metadata[key] = matrix[key];
                    events.push({ type: 'matrix_metadata', packetId, field: key, value: matrix[key] });
                }
            }
            if ((matrix.sourceCount !== undefined && matrix.sourceCount !== 1) ||
                (matrix.addressingMode !== undefined && matrix.addressingMode !== 'LINEAR')) {
                events.push({ type: 'warning', message: 'Matrix differs from the expected single-source linear Calrec GPIO matrix.' });
            }
            for (const connection of Object.values(matrix.connections || {})) {
                const target = connection.target;
                if (!Number.isInteger(target) || target < 0 || target >= this.count) continue;
                const disposition = connection.disposition || 'TALLY';
                if (disposition === 'PENDING' || disposition === 'LOCKED') {
                    events.push({ type: 'connection_ignored', packetId, target, disposition });
                    continue;
                }
                const operation = connection.operation || 'ABSOLUTE';
                const previous = this.states.get(target);
                const reportedSources = connection.sources || [];
                let sources;
                if (operation === 'ABSOLUTE') sources = new Set(reportedSources);
                else if (previous) {
                    sources = new Set(previous.sources);
                    for (const source of reportedSources) {
                        if (operation === 'CONNECT') sources.add(source);
                        else if (operation === 'DISCONNECT') sources.delete(source);
                    }
                } else {
                    events.push({ type: 'warning', packetId,
                        message: `GPO ${target + 1}: delta received before an absolute baseline; state remains UNKNOWN.` });
                    continue;
                }
                const active = sources.has(0);
                this.states.set(target, { active, sources: [...sources] });
                const first = previous === undefined;
                if (first || previous.active !== active) {
                    events.push({ type: first ? 'initial_state' : 'state_change', packetId,
                        gpo: target + 1, target, active, previous: first ? null : previous.active,
                        edge: first ? 'BASELINE' : active ? 'RISING' : 'FALLING',
                        sources: [...sources], operation, disposition });
                }
            }
        }
        return events;
    }

    snapshot() {
        return Array.from({ length: this.count }, (_, i) => ({
            gpo: i + 1, target: i, active: this.states.get(i)?.active ?? null
        }));
    }
}

module.exports = { directoryRequest, elements, MatrixTracker };

