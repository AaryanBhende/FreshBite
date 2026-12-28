import star from '../assets/icons/star.svg';
import calendar from '../assets/icons/calneder-check.svg';

const publicIcons = import.meta.env.BASE_URL + 'assets/icons/';
const icons = {
  star,
  calendar,
  location: publicIcons + 'location.svg',
  email: publicIcons + 'email.svg',
  eco: publicIcons + 'eco.svg',
};

export default function AssetIcon({ name, className = '' }) {
  return <img src={icons[name]} alt="" aria-hidden="true" className={`asset-icon ${className}`} />;
}
