import { propertyHierarchyPath, type HierarchyFloor } from './propertyHierarchy';

export function infoLine(...parts: Array<string | number | null | undefined>) {
  return parts.map((part) => String(part ?? '').trim()).filter(Boolean).join(' · ');
}

export function personChoice(person: {
  id: string;
  reference?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  phone1?: string | null;
  phone2?: string | null;
  email?: string | null;
  identityNumber?: string | null;
  cin?: string | null;
  jobTitle?: string | null;
  category?: string | null;
}) {
  const name = `${person.firstName || ''} ${person.lastName || ''}`.trim();
  return {
    value: person.id,
    label: person.reference ? `${person.reference} — ${name}` : name,
    detail: infoLine(person.phone1, person.phone2, person.email, person.identityNumber || person.cin, person.jobTitle || person.category),
  };
}

export function projectChoice(project: {
  id: string;
  name: string;
  reference?: string | null;
  city?: string | null;
  address?: string | null;
  status?: string | null;
  client?: { firstName?: string | null; lastName?: string | null; reference?: string | null } | null;
  location?: { name?: string | null; city?: string | null } | null;
}) {
  const client = project.client
    ? `${project.client.firstName || ''} ${project.client.lastName || ''}`.trim()
    : '';
  return {
    value: project.id,
    label: project.reference ? `${project.reference} — ${project.name}` : project.name,
    detail: infoLine(project.city, project.location?.name, project.address, client, project.status),
  };
}

export function propertyChoice(property: {
  id: string;
  name: string;
  reference?: string | null;
  type?: string | null;
  status?: string | null;
  project?: { name?: string | null; reference?: string | null } | null;
  floor?: HierarchyFloor | null;
}) {
  return {
    value: property.id,
    label: property.reference ? `${property.reference} — ${property.name}` : property.name,
    detail: infoLine(property.project?.name, propertyHierarchyPath(property.floor), property.type, property.status),
  };
}

export function chantierChoice(chantier: {
  id: string;
  name: string;
  address?: string | null;
  status?: string | null;
  managerName?: string | null;
  project?: { name?: string | null; city?: string | null; reference?: string | null } | null;
}) {
  return {
    value: chantier.id,
    label: chantier.name,
    detail: infoLine(chantier.project?.name, chantier.project?.city, chantier.address, chantier.managerName, chantier.status),
  };
}

export function supplierChoice(supplier: {
  id: string;
  companyName: string;
  reference?: string | null;
  phone1?: string | null;
  phone2?: string | null;
  email?: string | null;
  ice?: string | null;
  city?: string | null;
}) {
  return {
    value: supplier.id,
    label: supplier.reference ? `${supplier.reference} — ${supplier.companyName}` : supplier.companyName,
    detail: infoLine(supplier.phone1, supplier.phone2, supplier.email, supplier.ice ? `ICE ${supplier.ice}` : '', supplier.city),
  };
}
