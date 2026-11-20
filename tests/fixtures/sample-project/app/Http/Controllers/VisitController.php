<?php

namespace App\Http\Controllers;

use App\Models\Visit;

class VisitController extends Controller
{
    public function index()
    {
        return Visit::with('fieldManager')->latest()->paginate();
    }

    /** Ends a field visit and stores how long it took. */
    public function end(Visit $visit)
    {
        $visit->ended_at = now();
        $visit->duration_minutes = $visit->started_at->diffInMinutes($visit->ended_at);
        $visit->save();

        return $visit;
    }
}
