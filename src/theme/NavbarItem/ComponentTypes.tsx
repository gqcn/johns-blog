import ComponentTypes from '@theme-original/NavbarItem/ComponentTypes';
import AiNavbarItem from './AiNavbarItem';
import ColumnNavbarItem from './ColumnNavbarItem';
import MoreNavbarItem from './MoreNavbarItem';
import SectionNavbarItem from './SectionNavbarItem';

export default {
  ...ComponentTypes,
  'custom-aiSection': AiNavbarItem,
  'custom-columnLink': ColumnNavbarItem,
  'custom-moreDropdown': MoreNavbarItem,
  'custom-sectionLink': SectionNavbarItem,
  'custom-thousandGpuColumn': ColumnNavbarItem,
};
