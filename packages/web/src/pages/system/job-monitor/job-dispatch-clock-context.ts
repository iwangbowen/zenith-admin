import { createContext, useContext } from 'react';

export const DispatchClockContext = createContext(0);

export function useDispatchNow() {
  return useContext(DispatchClockContext);
}
