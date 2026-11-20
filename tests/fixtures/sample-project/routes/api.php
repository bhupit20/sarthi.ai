<?php

use App\Http\Controllers\VisitController;
use Illuminate\Support\Facades\Route;

Route::middleware('auth:sanctum')->group(function () {
    Route::get('/visits', [VisitController::class, 'index']);
    Route::post('/visits/{visit}/end', [VisitController::class, 'end']);
});
