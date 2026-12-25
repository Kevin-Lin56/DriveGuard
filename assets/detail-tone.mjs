// Display only: no model outputs, fatigue thresholds, or alerts are changed.
export function detailTone(field, label) {
  switch (field) {
    case 'eye': return label === 'OpenEyes' ? 'normal' : label === 'CloseEyes' ? 'attention' : '';
    case 'mouth': return label === 'NOyawn' ? 'normal' : label === 'yawn' ? 'attention' : '';
    case 'head': return label === 'Normal' ? 'normal' : label === 'Abnormal' ? 'attention' : '';
    default: return '';
  }
}
