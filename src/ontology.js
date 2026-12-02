import { readFileSync } from 'node:fs';

const source = new URL('../data/wms-ontology.json', import.meta.url);
const isText = (value) => typeof value === 'string' && value.trim().length > 0;
const isId = (value) => typeof value === 'string' && /^[a-z][a-z0-9_]*$/.test(value);

function requireField(condition, detail) {
  if (!condition) throw new Error(`wms-ontology.json: ${detail}`);
}

export function validateOntology(document) {
  const concepts = document?.concepts;
  requireField(Array.isArray(concepts) && concepts.length > 0, 'expected a non-empty concepts array');
  const ids = new Set();

  for (const [index, concept] of concepts.entries()) {
    requireField(isId(concept?.id), `concepts[${index}] needs a lower_snake_case id`);
    const { id, preferred, aliases, relations } = concept;
    requireField(!ids.has(id), `duplicate concept id "${id}"`);
    ids.add(id);

    for (const lang of ['th', 'en']) {
      requireField(isText(preferred?.[lang]), `${id}.preferred.${lang} needs a label`);
      const terms = aliases?.[lang];
      requireField(Array.isArray(terms) && terms.every(isText), `${id}.aliases.${lang} needs an array of labels`);
    }
    requireField(Array.isArray(relations), `${id}.relations needs an array`);
    if (Object.hasOwn(concept, 'categoryValue')) {
      requireField(isText(concept.categoryValue), `${id}.categoryValue needs a SQLite category value`);
    }
  }

  for (const { id, relations } of concepts) {
    for (const relation of relations) {
      requireField(isId(relation?.type) && isId(relation?.target), `${id}.relations requires type and target identifiers`);
      requireField(ids.has(relation.target), `${id}.relations refers to unknown concept "${relation.target}"`);
    }
  }
}

export function loadActiveConcepts(categories) {
  let document;
  try {
    document = JSON.parse(readFileSync(source, 'utf8'));
  } catch (cause) {
    throw new Error(`Cannot read wms-ontology.json: ${cause.message}`, { cause });
  }
  validateOntology(document);
  const active = document.concepts.filter((concept) => !concept.categoryValue || categories.includes(concept.categoryValue));
  const ids = new Set(active.map((concept) => concept.id));
  return active.map((concept) => ({
    ...concept,
    relations: concept.relations.filter(({ target }) => ids.has(target)),
  }));
}
