import type { Channel } from '@widget-js/core'
import { ElectronApi, ElectronUtils } from '@widget-js/core'
import { useLayoutEffect, useRef } from 'react'

type IpcCallback = (...args: any[]) => unknown
type IpcUnsubscribe = () => void | Promise<void>

const ipcApi = ElectronApi as typeof ElectronApi & {
  subscribeIpc?: (channel: string, callback: IpcCallback) => IpcUnsubscribe | Promise<IpcUnsubscribe>
}

interface IpcSubscription {
  callbacks: Set<IpcCallback>
  unsubscribe?: IpcUnsubscribe
  queue: Promise<void>
}

// A single listener also supports older core/host versions that remove by channel.
const subscriptions = new Map<string, IpcSubscription>()

function reportError(error: unknown) {
  console.error('[widget-js/app] IPC subscription failed:', error)
}

function reconcile(channel: string, subscription: IpcSubscription) {
  subscription.queue = subscription.queue.then(async () => {
    if (subscription.callbacks.size > 0 && !subscription.unsubscribe) {
      const dispatch: IpcCallback = (...args) => {
        for (const callback of [...subscription.callbacks]) {
          if (!subscription.callbacks.has(callback)) {
            continue
          }
          try {
            void Promise.resolve(callback(...args)).catch(reportError)
          }
          catch (error) {
            reportError(error)
          }
        }
      }
      let unsubscribe: IpcUnsubscribe
      if (typeof ipcApi.subscribeIpc === 'function') {
        unsubscribe = await ipcApi.subscribeIpc(channel, dispatch)
      }
      else {
        // The app may load a new host with an older published core package.
        const bridge = ElectronUtils.getAPI()
        if (typeof bridge?.subscribeIpc === 'function') {
          unsubscribe = await bridge.subscribeIpc(channel, dispatch)
        }
        else {
          await ElectronApi.addIpcListener(channel, dispatch)
          unsubscribe = () => ElectronApi.removeIpcListener(channel)
        }
      }
      if (typeof unsubscribe !== 'function') {
        throw new TypeError('The host did not return an IPC cleanup function')
      }
      subscription.unsubscribe = unsubscribe
    }
    if (subscription.callbacks.size === 0 && subscription.unsubscribe) {
      await subscription.unsubscribe()
      subscription.unsubscribe = undefined
    }
    if (subscription.callbacks.size === 0 && !subscription.unsubscribe && subscriptions.get(channel) === subscription) {
      subscriptions.delete(channel)
    }
  }).catch(reportError)
}

export function useIpcListener(channel: Channel | string, callback: (...args: any[]) => void) {
  const callbackRef = useRef(callback)

  useLayoutEffect(() => {
    callbackRef.current = callback
  }, [callback])

  useLayoutEffect(() => {
    let subscription = subscriptions.get(channel)
    if (!subscription) {
      subscription = { callbacks: new Set(), queue: Promise.resolve() }
      subscriptions.set(channel, subscription)
    }
    const handler: IpcCallback = (...args) => callbackRef.current(...args)
    subscription.callbacks.add(handler)
    reconcile(channel, subscription)
    return () => {
      if (subscription.callbacks.delete(handler)) {
        reconcile(channel, subscription)
      }
    }
  }, [channel])
}
