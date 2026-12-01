export function phonePairText(phone1?: string | null, phone2?: string | null) {
  return [phone1, phone2].map((phone) => String(phone || '').trim()).filter(Boolean).join(' / ');
}

/** Les deux numéros d'une fiche, l'un sous l'autre. */
export function PhonePair({
  phone1,
  phone2,
}: {
  phone1?: string | null;
  phone2?: string | null;
}) {
  const phones = [phone1, phone2].map((phone) => String(phone || '').trim()).filter(Boolean);
  if (!phones.length) return <>—</>;
  return (
    <span className="flex flex-col leading-tight">
      {phones.map((phone) => (
        <a key={phone} href={`tel:${phone}`} className="hover:text-[#007aff]" onClick={(e) => e.stopPropagation()}>
          {phone}
        </a>
      ))}
    </span>
  );
}
