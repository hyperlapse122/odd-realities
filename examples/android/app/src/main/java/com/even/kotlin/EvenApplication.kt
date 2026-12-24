package com.even.kotlin

import android.app.Application
import com.even.kotlin.ble.EvenBleController

class EvenApplication : Application() {
    lateinit var controller: EvenBleController
        private set

    override fun onCreate() {
        super.onCreate()
        controller = EvenBleController(this)
    }
}
